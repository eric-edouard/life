# Rebuild data changes (10 Dec)

One line per stored shape that changed, and how the owner's existing data maps.

- Phone `library.sqlite`: the `feed_text` search table and the `feed_rows_conversation` index are dropped (a library
  migration); no screen read them. The feed's rows, cursor and outbox stay as they are; nothing re-downloads.
