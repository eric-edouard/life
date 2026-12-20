// whatsapp-link is a single supervised Windows linked device. Privacy: only
// link/sync/unlink connect to WhatsApp (device keys, protocol acknowledgments
// and logout). Closing stdin stops it. No content logs or history downloads.
package main

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"go.mau.fi/libsignal/logger"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	_ "modernc.org/sqlite"
)

type record map[string]any

func person(j types.JID) bool {
	return j.User != "" && (j.Server == types.DefaultUserServer || j.Server == types.HiddenUserServer)
}

func message(m *events.Message, lookup func(types.JID) types.JID) record {
	i := m.Info
	if m.IsEdit || m.IsViewOnce || m.SourceWebMsg != nil || i.ID == "" || i.Timestamp.IsZero() || !person(i.Sender) {
		return nil
	}
	text := m.Message.GetConversation()
	if text == "" {
		text = m.Message.GetExtendedTextMessage().GetText()
	}
	if strings.TrimSpace(text) == "" {
		return nil
	}
	normalize := func(j, alt types.JID) types.JID {
		j = j.ToNonAD()
		if j.Server == types.HiddenUserServer {
			if alt.Server != types.DefaultUserServer || alt.User == "" {
				alt = lookup(j)
			}
			if alt.Server == types.DefaultUserServer && alt.User != "" {
				return alt.ToNonAD()
			}
		}
		return j
	}
	sender := normalize(i.Sender, i.SenderAlt)
	chat := i.Chat.ToNonAD()
	switch {
	case chat.Server == types.GroupServer && chat.User != "":
	case person(chat):
		if i.IsFromMe {
			chat = normalize(chat, i.RecipientAlt)
		} else {
			chat = sender
		}
	default:
		return nil
	}
	out := record{"type": "message", "chat": chat.String(), "sender": sender.String(), "fromMe": i.IsFromMe, "text": text, "id": i.ID, "at": i.Timestamp.UTC().Format(time.RFC3339Nano)}
	if !i.IsFromMe && i.PushName != "" {
		out["senderName"] = i.PushName
	}
	return out
}

// Serialize text delivery. Only the archive can confirm that a message is durable.
// EOF cancels outstanding delivery, leaving the device buffer available on replay.
func archiveWriter(ctx context.Context, w io.Writer, saved <-chan byte) func(record) bool {
	var mu sync.Mutex
	enc := json.NewEncoder(w)
	return func(r record) bool {
		mu.Lock()
		defer mu.Unlock()
		if ctx.Err() != nil || enc.Encode(r) != nil {
			return false
		}
		if r["type"] != "message" {
			return true
		}
		select {
		case b := <-saved:
			return b == '1'
		case <-ctx.Done():
			return false
		}
	}
}

func run(ctx context.Context, mode string, emit func(record) bool) string {
	db, err := sqlstore.New(ctx, "sqlite", "session.sqlite?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=temp_store(2)", nil)
	if err != nil {
		return "store"
	}
	defer db.Close()
	device, err := db.GetFirstDevice(ctx)
	if err != nil {
		return "store"
	}
	if device.ID == nil && mode != "link" {
		emit(record{"type": "unlinked"})
		return ""
	}
	if device.ID != nil && mode == "link" {
		return "already-linked"
	}
	client := whatsmeow.NewClient(device, nil)
	client.BackgroundEventCtx = ctx
	client.SynchronousAck = true
	client.EnableDecryptedEventBuffer = true
	client.ManualHistorySyncDownload = true
	client.DisableManualHistorySyncReceipt = true
	client.EnableAutoReconnect = false // supervisor owns reconnect, including backoff
	defer client.Disconnect()
	var qr <-chan whatsmeow.QRChannelItem
	if mode == "link" {
		qr, err = client.GetQRChannel(ctx)
		if err != nil {
			return "pairing"
		}
	}
	status := make(chan any, 8)
	client.AddEventHandlerWithSuccessStatus(func(e any) bool {
		switch v := e.(type) {
		case *events.Connected, *events.Disconnected, events.PermanentDisconnect:
			select {
			case status <- e:
			case <-ctx.Done():
			}
		case *events.Message:
			if mode == "unlink" {
				return false
			}
			out := message(v, func(j types.JID) types.JID { alt, _ := device.GetAltJID(ctx, j); return alt })
			if out != nil {
				return emit(out)
			}
		}
		return true
	})
	if err := client.ConnectContext(ctx); err != nil {
		return "connection"
	}
	timeout := time.NewTimer(45 * time.Second)
	defer timeout.Stop()
	for {
		select {
		case <-ctx.Done():
			return ""
		case <-timeout.C:
			return "timeout"
		case item, ok := <-qr:
			if !ok {
				return "pairing"
			}
			switch item.Event {
			case whatsmeow.QRChannelEventCode:
				emit(record{"type": "qr", "code": item.Code})
				timeout.Reset(item.Timeout + 5*time.Second)
			case whatsmeow.QRChannelSuccess.Event:
				qr = nil
				timeout.Reset(45 * time.Second)
			case whatsmeow.QRChannelTimeout.Event:
				return "timeout"
			default:
				return "pairing"
			}
		case e := <-status:
			switch e.(type) {
			case *events.Connected:
				timeout.Stop()
				qr = nil
				if mode == "unlink" {
					logout, cancel := context.WithTimeout(ctx, 20*time.Second)
					defer cancel()
					if client.Logout(logout) != nil {
						return "logout"
					}
					emit(record{"type": "unlinked"})
					return ""
				}
				emit(record{"type": "connected"})
			case *events.LoggedOut:
				emit(record{"type": "unlinked"})
				return ""
			default:
				return "connection"
			}
		}
	}
}

// libsignal's default logger writes protocol diagnostics to stdout.
type silent struct{}

func (silent) Debug(string, string)   {}
func (silent) Info(string, string)    {}
func (silent) Warning(string, string) {}
func (silent) Error(string, string)   {}
func (silent) Configure(string)       {}

func main() {
	logger.Logger = silent{}
	log.SetOutput(io.Discard)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	saved := make(chan byte)
	go func() {
		var b [1]byte
		for {
			if _, err := io.ReadFull(os.Stdin, b[:]); err != nil {
				break
			}
			select {
			case saved <- b[0]:
			case <-ctx.Done():
				return
			}
		}
		cancel()
		time.Sleep(2 * time.Second)
		os.Exit(0) // also bound a stuck network call or blocked stdout
	}()
	emit := archiveWriter(ctx, os.Stdout, saved)
	reason := "arguments"
	if len(os.Args) == 3 && filepath.IsAbs(os.Args[2]) {
		switch os.Args[1] {
		case "link", "sync", "unlink":
			reason = "store"
			if os.MkdirAll(os.Args[2], 0700) == nil && os.Chdir(os.Args[2]) == nil {
				reason = run(ctx, os.Args[1], emit)
			}
		}
	}
	if reason != "" && ctx.Err() == nil {
		emit(record{"type": "error", "reason": reason})
		os.Exit(1)
	}
}
