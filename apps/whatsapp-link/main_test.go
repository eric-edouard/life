package main

import (
	"context"
	"io"
	"reflect"
	"testing"
	"time"

	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/proto/waWeb"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
)

func TestNoImplicitPairing(t *testing.T) {
	t.Chdir(t.TempDir())
	for _, mode := range []string{"sync", "unlink"} {
		var got []record
		reason := run(context.Background(), mode, func(r record) bool { got = append(got, r); return true })
		if reason != "" || !reflect.DeepEqual(got, []record{{"type": "unlinked"}}) {
			t.Fatal(mode, reason, got)
		}
	}
}

func TestLiveText(t *testing.T) {
	text := "a\nb"
	m := &events.Message{Message: &waE2E.Message{Conversation: &text}}
	m.Info.ID = "example"
	m.Info.Timestamp = time.Unix(1, 0).In(time.FixedZone("local", 3600))
	m.Info.Sender = types.JID{User: "11", Server: types.HiddenUserServer, Device: 7}
	m.Info.Chat = m.Info.Sender
	m.Info.SenderAlt = types.JID{User: "22", Server: types.DefaultUserServer, Device: 7}
	m.Info.PushName = "Example"
	lookup := func(j types.JID) types.JID { return types.EmptyJID }
	want := record{"type": "message", "id": "example", "at": "1970-01-01T00:00:01Z", "sender": "22@s.whatsapp.net", "chat": "22@s.whatsapp.net", "senderName": "Example", "text": text, "fromMe": false}
	check := func() {
		t.Helper()
		if got := message(m, lookup); !reflect.DeepEqual(got, want) {
			t.Fatalf("%v != %v", got, want)
		}
	}
	check()
	m.Info.Chat = types.NewJID("33", types.GroupServer)
	want["chat"] = "33@g.us"
	check()
	m.Message = &waE2E.Message{ExtendedTextMessage: &waE2E.ExtendedTextMessage{Text: &text}}
	m.Info.IsFromMe = true
	want["fromMe"] = true
	delete(want, "senderName")
	check()
	m.Info.Chat = types.NewJID("44", types.HiddenUserServer)
	m.Info.RecipientAlt = types.NewJID("55", types.DefaultUserServer)
	want["chat"] = "55@s.whatsapp.net"
	check()
	m.Info.RecipientAlt = types.EmptyJID
	want["chat"] = "44@lid"
	check()
	want = nil
	m.Info.Chat = types.StatusBroadcastJID
	check()
	m.Info.Chat = m.Info.Sender
	m.IsEdit = true
	check()
	m.IsEdit = false
	m.SourceWebMsg = &waWeb.WebMessageInfo{}
	check()
	m.SourceWebMsg = nil
	m.IsViewOnce = true
	check()
	m.IsViewOnce = false
	m.Message = &waE2E.Message{ImageMessage: &waE2E.ImageMessage{Caption: &text}}
	check()
}

func TestArchiveConfirmation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	saved := make(chan byte)
	send := archiveWriter(ctx, io.Discard, saved)
	if !send(record{"type": "connected"}) {
		t.Fatal("state must not wait for storage")
	}
	done := make(chan bool, 1)
	for _, b := range []byte{'1', '0', 0} {
		go func() { done <- send(record{"type": "message"}) }()
		if b == 0 {
			cancel()
		} else {
			select {
			case <-done:
				t.Fatal("reported success before archive confirmation")
			case saved <- b:
			case <-time.After(time.Second):
				t.Fatal("writer stalled")
			}
		}
		if <-done != (b == '1') {
			t.Fatal("wrong delivery result")
		}
	}
}
