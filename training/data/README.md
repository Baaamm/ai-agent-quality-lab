# Seed questions

`questions.json` holds invented customer messages for the travel bot, written in English.
Every entry has a `label` that was written down together with the message. It counts as one vote;
the keyword rules of the bot and, if you start one, a local model are the other voters.

This is demo data. It contains no real customer messages. Do not put real ones into a public repository.

The test set is **not** in this folder. It is derived from `data/travelbot/cases.json` every time
(`src/training/testset.ts`), and the data step removes every training message that equals or nearly
equals a test message.
