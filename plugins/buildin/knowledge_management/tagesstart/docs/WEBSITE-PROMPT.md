# The website prompt

The copyable prompt lives on corvin-labs.com at `journey/try-tagesstart/` (Corvin-Website repo:
`journey/try-tagesstart/prompt.txt`, shown and copied verbatim by `index.html`). Pasted into a fresh Corvin chat it:

0. shows a preview with an invented example task and changes nothing - then **stops** until the operator writes "weiter";
1. creates the project `tagesstart` from the template "Plugin and panel" (`project_templates`, ADR-2318): knowledge base
   with initiative, epic "Setup" and start tasks, and its Tasks board;
2. installs and enables this plugin from the marketplace index (`plugin:buildin-knowledge_management-tagesstart`);
3. seeds the starter entries (`POST /v1/console/tagesstart/examples`);
4. posts the CorvinTV welcome video into the chat "Tagesstart";
5. runs the sentence "Erinnere mich morgen um neun an den Zahnarzt" (with a fixed `request_id`, so a second run adds nothing);
6. checks that everything arrived everywhere and exits non-zero otherwise.

Every block is self-contained (localhost login, CSRF from `/auth/whoami`) and idempotent, so an interrupted run is
resumed by running the same step again. The E2E test executes exactly these blocks.
