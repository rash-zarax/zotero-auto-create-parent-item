<div align="center">

<img src="src/icons/logo.svg" width="112" alt="Auto-create Parent Item logo">

# Auto-create Parent Item for Zotero

**Turn loose PDFs and e-books into complete Zotero items, using the DOI or ISBN inside them.**

[![Zotero 9 and 10](https://img.shields.io/badge/Zotero-9%20%7C%2010-2f5d50?style=flat-square&logo=zotero&logoColor=white)](https://www.zotero.org)
[![Latest release](https://img.shields.io/github/v/release/rash-zarax/zotero-auto-create-parent-item?style=flat-square&color=2f5d50)](https://github.com/rash-zarax/zotero-auto-create-parent-item/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/rash-zarax/zotero-auto-create-parent-item/total?style=flat-square&color=2f5d50)](https://github.com/rash-zarax/zotero-auto-create-parent-item/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f5d50?style=flat-square)](LICENSE)

[Install](#install) · [Use](#use) · [Supported files](#supported-files) · [How it works](#how-it-works) · [Privacy](#privacy)

</div>

A PDF dropped into Zotero without a parent item has no author, year or publisher, so it can't be cited. This plugin reads the file, finds its identifier, looks it up, and creates the parent item for you, for one file or for hundreds.

| Before | After |
| --- | --- |
| ![Seven PDFs without parent items](docs/images/before.png) | ![The same files under complete items with authors](docs/images/after.png) |

## Features

- **One right-click for any number of files**: select them and choose *Auto-create Parent Item from DOI/ISBN*.
- **Automatic mode**: optionally handles new attachments in the background as you add them.
- **PDF, EPUB, Markdown, Kindle and more**: see [supported files](#supported-files).
- **DOI, ISBN-10, ISBN-13, arXiv ID and PMID**.
- **Guards against wrong matches**: the title found online is compared with the file, so a DOI that is only cited isn't used.
- **Keeps your library tidy**: collections are kept, and files are renamed if your Zotero settings allow it.

## Install

1. Download `auto-create-parent-item.xpi` from the [latest release](https://github.com/rash-zarax/zotero-auto-create-parent-item/releases/latest). In Firefox, right-click the link and choose *Save Link As…*
2. In Zotero, open **Tools → Plugins**.
3. Click the gear icon, choose **Install Plugin From File…** and select the downloaded file.

Zotero installs later versions from this page automatically.

## Use

### Existing files

1. Select one or more attachments that have no parent item.
2. Right-click and choose **Auto-create Parent Item from DOI/ISBN**.

A window shows the result for each file:

![Progress window with a result for each file](docs/images/progress.png)

*Please check* in front of a result means that the ISBN was found, but the title in the catalogue doesn't clearly match the file.

### New files

Open Zotero's settings, choose **Auto-create Parent Item**, and tick the box. It is off by default.

![Settings page with the automatic mode switched on](docs/images/settings.png)

Automatic mode only uses results whose title matches the file. It ignores files that arrive through sync, because the computer they were added on takes care of them.

## Supported files

| Type | Extensions | Where the identifier is looked for |
| --- | --- | --- |
| PDF | `.pdf` | First 5 pages, then the first 10 |
| EPUB | `.epub` | Metadata, copyright page and opening chapters |
| Markdown, text | `.md` `.markdown` `.txt` | Front matter and text |
| Kindle, Mobipocket | `.mobi` `.azw` `.azw3` `.prc` | Metadata and text. Metadata only if the book has DRM |
| FictionBook | `.fb2` | Metadata and text |
| DjVu | `.djvu` `.djv` | File name only |

A 13-digit ISBN in the file name is used for every type.

## How it works

1. The opening part of the file is read on your computer and searched for identifiers. ISBN check digits are verified, and reference lists are skipped.
2. Each identifier is looked up with Zotero's own translators. [Open Library](https://openlibrary.org) is tried if they don't know an ISBN.
3. The title that comes back is compared with the file.
4. If nothing fits, Zotero's built-in recognition is tried for PDFs and EPUBs, with the same title check.

## Limitations

- Scanned PDFs without a text layer can't be read. Run OCR on them first.
- The plugin doesn't check whether an item is already in your library. Zotero's *Duplicate Items* view can merge any doubles.
- Lookups depend on public catalogues, which are sometimes slow or unavailable.

## Privacy

Identifiers are sent to the services that resolve them, such as doi.org, Crossref, arXiv, library catalogues and Open Library. If no identifier fits, Zotero's built-in recognition sends text from the first pages of a PDF to Zotero's server, just as its own *Retrieve Metadata* command does. The plugin collects nothing itself.

## Development

The plugin is plain JavaScript in [`src`](src), without dependencies.

| File | Purpose |
| --- | --- |
| `bootstrap.js` | Menu, automatic mode, lookups and creating items |
| `extract.js` | Reading text from each file type |
| `identifiers.js` | Finding identifiers and comparing titles |

Build the `.xpi` on Windows:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build.ps1
```

Bug reports and suggestions are welcome in [Issues](https://github.com/rash-zarax/zotero-auto-create-parent-item/issues).

## License

[MIT](LICENSE). This is an independent project and is not affiliated with Zotero.
