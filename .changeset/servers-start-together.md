---
"@audit/server": patch
---

Two servers of one workspace can start at the same moment. Before, one of them could stop with "tuple concurrently updated" and had to be started again. Sharing one data folder, neither removes the component files the other is starting from.
