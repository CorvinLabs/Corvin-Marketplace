# Cyber-School

Learning helper for a school pupil (grades 5-10). A sandboxed panel lets the pupil set grade and interests, ask a question and attach own photos, music or videos. It builds a ready prompt for the chat, where the bundled skill `assistant.cyber_school_explainer` explains at the pupil's level and CorvinTV makes a narrated explainer video on request.

## Features
- Panel with four states: empty, loading, failed, filled.
- Grade and interests stay in the browser only; nothing is sent anywhere by the panel.
- Skill `skills/assistant.cyber_school_explainer/SKILL.md`: core idea first, example from the pupil's interests, English technical terms, safety note, one comprehension question, rating request.
- Video request is handed to CorvinTV; the plugin itself starts no video.

## Installation
Marketplace -> Learning -> Cyber-School -> Install, then enable it (it is a community plugin and needs your consent). Reload the console with Ctrl+Shift+R. The panel appears in the sidebar.

## Configuration
None.

## Security and permissions
`network_egress: none`, `pii_risk: medium` (a minor's grade and interests, browser only), `requires_consent: false`. The panel runs in a sandboxed frame without network access. The plugin never writes the audit chain.

## Not done yet
The curriculum minimum profile from the Bremen LIS plans, and an automatic refresh when skills change.

## Tests
`python -m pytest tests` (contract tests plus browser E2E; the E2E tests need a local Edge or Chromium).

## Support
https://github.com/CorvinLabs/Corvin-Marketplace/issues
