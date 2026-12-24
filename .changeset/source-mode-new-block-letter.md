---
"@audit/server": patch
---

Source mode no longer repeats the last letter of a new block's text now and then. It happened when the
block's new id ended with the same letter: "item" was saved as "itemm".
