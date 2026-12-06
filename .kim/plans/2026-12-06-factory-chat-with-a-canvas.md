# The factory chat (#26): design

The chat is the coordinator. It is where the owner talks about what he wants done. It creates work, and it acts on the work that already exists.

## Decided

- **Layout:** a chat with a canvas beside it.
- **Design before filing:** a new item is drafted on the canvas, and the design round happens in the chat, so the item reaches the line with its mockup agreed.
- **What the canvas shows:**
  - a draft item: its title, kind, examples and mockups;
  - an existing item or issue, with the proposed changes marked;
  - mockups to choose between;
  - the board, or the Your turn screen.

  It does not show a session's live work.

- **The design round:** talking by default. When there are several choices to make, the coordinator opens a kim interview **on the canvas**. That interview has **no chat of its own**: the factory chat is its chat, and the coordinator hears answers and replies there.
- **An agreed mockup skips the factory's mockup round.** It becomes the binding design in the brief, and the item goes straight to contract and build. The walkthrough still checks the built screen.

- **Layout A:** the chat on the left, the canvas on the right.
- **One ongoing chat,** with a list of drafts in progress beside it that you can return to.
- **The coordinator wakes on its own** for:
  - a hold for the coordinator;
  - a fix issue filed by a retro;
  - a queued item that can't start;
  - `factory doctor` findings;
  - a merged engine change, after which it reinstalls.

  Its work shows in the chat as short updates.

- **On a phone:** the chat fills the screen, and a canvas item opens as a full-screen sheet from its chip.

- **The drafts list:** a collapsible strip at the top of the chat.
- **Where Chat sits:** a third switch beside Floor and Your turn.
- **The confirm:** a card pinned to the bottom of the canvas, beside what it files. The chat only points to it.
- **The agreed mockups:** the six screens in `.kim/mockups/factory-chat/`.

## Next

Commit the mockups → rewrite #26 with them as its binding design → add it to the line.
