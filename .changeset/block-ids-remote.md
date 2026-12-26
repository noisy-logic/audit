---
"@audit/server": patch
---

An editor no longer gives a block another person wrote an id of its own once the source view had
loaded, so two people can no longer give one block two ids and break the block links to it.
