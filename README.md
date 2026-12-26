# Cardleaf

Flashcards in Obsidian: create them from notes, review them with FSRS spaced repetition, exchange decks with Anki.

| Review | Decks |
|---|---|
| ![Review view](docs/review.png) | ![Deck list](docs/decks.png) |

## Creating cards

| Command | Result |
|---|---|
| Create card | Empty editor with preview. Images can be pasted or dropped. |
| Create card from selection | Editor filled from the selection. |
| Create cloze card from selection | The paragraph becomes a cloze card that hides the selection. |
| Collect cards from current note | Lists the cards written in the note and adds the checked ones. |

Syntax recognised when collecting:

```
front :: back
front ::: back          (both directions)

question
?                       (?? for both directions)
answer

The {{c1::mitochondria}} produces ATP.
The ==mitochondria== produces ATP.
```

Notes are never modified. Running the command again recognises cards it has already added and offers to update changed ones. A `cards-deck` property sets the deck for a note.

LaTeX and embedded images work in all card fields.

## Reviewing and managing

Space shows the answer, 1 to 4 rate it, E edits, S suspends, U undoes. The browser searches text and filters with `deck:`, `tag:`, `is:new`, `is:due`, `is:learning`, `is:review` and `is:suspended`; a leading `-` negates a term. Statistics show answers per day, upcoming reviews, retention and streak.

## Files

Everything is stored in the card folder (default `Cardleaf/`).

| File | Content |
|---|---|
| `<deck>.md` | Cards of one deck, as Markdown. Subfolders are subdecks. |
| `scheduling.json` | FSRS state per card. |
| `reviews.jsonl` | One line per answer. |
| `media/` | Files from imported packages. |
| `export/` | Exported packages. |

## Anki

Import and export use `.apkg` files: decks, tags, images, audio, basic, reversed and cloze notes, suspended cards and the interval of review cards. Limitations:

- The review history is not transferred.
- Cards in learning are exported as new.
- Custom note types are reduced to front and back; their templates and styling are not kept.
- Image occlusion notes are not supported.

## Installation

Download `cardleaf-<version>.zip` from the latest release and extract it into `<vault>/.obsidian/plugins/`, then enable Cardleaf under Community plugins. To update, replace the files; cards and settings are kept.

## Development

```
npm ci
npm test
npm run build
npm run package
```

## License

MIT. Bundled libraries are listed in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

Parts of this project were created with AI assistance.
