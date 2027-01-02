/**
 * What osascript runs to send one mail by Mail.app (`mail-app-send.ts`): its arguments are the sender, subject, text,
 * `to` and `cc` (an address a line), the message replied to (account, mailbox, Mail's id, Message-ID; empty for a new
 * mail), then the files' paths. Only preparation can report a refusal that leaves the draft open.
 */
export const MAIL_APP_SEND_SCRIPT = `on run argv
  try
    set m to my prepareMail(argv)
  on error why number n
    if n is -1743 then return "automation_refused"
    return "preparation_failed:" & why
  end try
  tell application "Mail"
    try
      if (send m) then return "sent"
    end try
    return "refused"
  end tell
end run

on prepareMail(argv)
  set {fromAddress, theSubject, theText, toList, ccList, onAccount, onMailbox, onId, onHeader} to items 1 thru 9 of argv
  set thePaths to {}
  if (count of argv) > 9 then set thePaths to items 10 thru -1 of argv
  tell application "Mail"
    set theAccount to missing value
    repeat with a in (every account whose enabled is true)
      if (email addresses of a) contains fromAddress then set theAccount to contents of a
    end repeat
    if theAccount is missing value then error "Mail has no account on for " & fromAddress
    set theSender to fromAddress
    set theName to full name of theAccount
    if theName is not missing value and theName is not "" then set theSender to theName & " <" & fromAddress & ">"
    if onId is "" then
      set m to make new outgoing message with properties {visible:false}
    else
      set onMessage to first message of mailbox onMailbox of account id onAccount whose id is (onId as integer)
      if (message id of onMessage) is not onHeader then error "Mail no longer has the message replied to"
      set m to reply onMessage without opening window and reply to all
    end if
    try
      set sender of m to theSender
      set subject of m to theSubject
      set content of m to theText
      try
        set message signature of m to missing value
      end try
      delete every to recipient of m
      delete every cc recipient of m
      delete every bcc recipient of m
      repeat with x in paragraphs of toList
        tell m to make new to recipient at end of to recipients with properties {address:contents of x}
      end repeat
      if ccList is not "" then
        repeat with x in paragraphs of ccList
          tell m to make new cc recipient at end of cc recipients with properties {address:contents of x}
        end repeat
      end if
      if (extract address from (sender of m)) is not fromAddress then error "Mail changed the sender"
      if my joinedLines(address of every to recipient of m) is not toList then error "Mail changed who it goes to"
      if my joinedLines(address of every cc recipient of m) is not ccList then error "Mail changed who is in copy"
      if (count of bcc recipients of m) is not 0 then error "Mail added a hidden recipient"
      considering case
        if (subject of m) is not theSubject then error "Mail changed the subject"
        if my bareText((content of m) as text) is not my bareText(theText) then error "Mail changed the text"
      end considering
      repeat with p in thePaths
        tell content of m to make new attachment with properties {file name:(POSIX file (contents of p)) as alias} at after the last paragraph
      end repeat
      if (count of thePaths) > 0 then delay 2
    on error why number n
      try
        delete m
      end try
      error why number n
    end try
    return m
  end tell
end prepareMail

on joinedLines(theList)
  set AppleScript's text item delimiters to linefeed
  set joined to theList as text
  set AppleScript's text item delimiters to ""
  return joined
end joinedLines

on bareText(t)
  set AppleScript's text item delimiters to linefeed
  set joined to (paragraphs of t) as text
  repeat while joined ends with linefeed
    if joined is linefeed then return ""
    set joined to text 1 thru -2 of joined
  end repeat
  set AppleScript's text item delimiters to ""
  return joined
end bareText`;
