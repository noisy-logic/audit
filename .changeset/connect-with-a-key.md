---
"@audit/server": minor
"@audit/web": minor
---

Connecting an AI provider takes its API key and nothing else.

- Choose the provider, paste the key and press **Connect**. The server reads the models the provider lists for your key, picks one, tries it and turns AI on; **Start chatting** opens the assistant.
- The model is picked from that list on the provider's row, instead of typed from memory. Only a server that lists no models asks for a name.
- **Works** now means that chatting works: the test calls the model as a conversation does, with the assistant's tools. Chats with OpenAI, Anthropic and OpenAI-compatible providers were refused with HTTP 400 while the test passed, because the tools were sent in the providers' strict mode.
- A key the provider refuses is said in the form and never saved, nor put in place of one that works.
- An embedding model can be chosen from the page: its size is asked of the model.
