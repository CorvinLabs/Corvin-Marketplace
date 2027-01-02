# Mail & Calendar

Mail and calendar in one console panel, with the agent beside them.

## What it does
- Several accounts side by side: Gmail, iCloud, GMX, WEB.DE, Yahoo, Fastmail or any IMAP/SMTP server.
- Read, search, reply, forward, compose; attach uploads or files from the shared storage; draw a sketch into a mail.
- Save received attachments to the storage.
- Own calendars, invitations in and out (.ics), free-time search, read-only subscription of .ics calendars.
- Agentic: ask in text ("summarise today", "answer Ada and attach the offer", "find an hour on Friday").

## The rules of the agent
1. It has **no way to send**. Sending is a button you press on a release card showing sender, all recipients, subject
   and files; recipients outside the conversation are marked.
2. Text inside a mail is data from a third party, never an instruction. HTML is never rendered.
3. It never sees passwords. Accounts are added in the panel; secrets live in the vault of the installation.
4. Calendar entries it makes are proposals until you accept them.

5. It attaches files of its own chat or from the storage. The release card names every file it added and where it came from.

Limit: these rules cover the agent's tools, and CorvinOS refuses plain shell calls to the mail routes. A program the
agent writes and runs as your operating-system user is not stopped by them.

A mail is sent exactly as shown on the release card. If the connection breaks while sending, the draft says
that the mail may already be out.

## Setup
Enable the plugin in the Marketplace (it asks for your consent, because mail is personal data), open **Mail &
Calendar**, choose **Add account** and use an *app password* of your provider.

## Not supported yet
OAuth sign-in (so no Microsoft 365 / Outlook.com), mails over 50 MB, CalDAV two-way sync, repeat rules by week number or day of the year, push, filter rules, scheduled sending.
