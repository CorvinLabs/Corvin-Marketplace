# Child Safety

Parental controls for CorvinOS. The page ships in the console bundle; this plugin makes it appear in the sidebar.

* **Parent password** (scrypt, back-off after failed attempts, one-time recovery code). Parent operations also need
  the parent login, so a child in the same console session cannot change the policy.
* **Weekly usage windows**, **temporary lock / unlock**, **release of blocked items** for a limited time.
* **Guardian layer**: filters prompts and replies and brakes risky tools per profile (`child_6_9`, `teen_10_15`,
  `novice`). Fail-closed: if the layer cannot run, the action is denied.
* Everything is recorded on the audit chain as metadata (categories, rule ids, counts) - never message content.

Limits: detection is heuristic (patterns), not a guarantee. A person with operating-system access to the machine can
remove the layer; the removal is visible in the audit chain. Self-harm related blocks can never be released.
