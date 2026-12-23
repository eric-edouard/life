# Appointments and deletions (#4820 item 1), 24 Dec 2026

Owner's decision: a deleted fact's appointment stops showing at once; Life also removes the calendar event it wrote from
it, only if he has not edited it since.

1. **Read time.** `readStoredAppointments` and `readArrivalAppointments` leave out an appointment resting on deleted or cut
   words. The night keeps the held id but sends no title for it.
2. **Never removed by the ordinary sync path.** An event resting on such words is kept, whatever the night then does.
3. **Removed only on proof**, through `removeOwned`: all its words are gone (every cited fact; for an agreed line, no
   surviving message holds its quote), and the event reads exactly as Life would write it. Anything unsure keeps it.

No stored format changes.
