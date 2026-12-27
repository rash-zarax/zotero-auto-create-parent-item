/* global Zotero, IOUtils, ChromeUtils, TextDecoder */

/**
 * Reads the opening part of an attachment as text.
 *
 * Each reader yields { text, title }: `text` is searched for identifiers, and `title` is the
 * part of the file that should contain its own title, used to reject identifiers of cited
 * works. A reader yields again only to offer more of the file if the first part had nothing.
 */
var TextExtractor = {
  // The title of a paper or book appears this close to the start of its text
  TITLE_CHARS: 6000,
  MAX_CHARS: 80000,
  MAX_BYTES: 400000,
  PDF_PAGE_LIMITS: [5, 10],

  READERS: {
    pdf: "_readPDF",
    epub: "_readEPUB",
    md: "_readMarkdown",
    markdown: "_readMarkdown",
    txt: "_readText",
    fb2: "_readFB2",
    mobi: "_readMobi",
    prc: "_readMobi",
    azw: "_readMobi",
    azw3: "_readMobi",
    // DjVu text is stored compressed in a format Zotero can't read
    djvu: "_readNothing",
    djv: "_readNothing"
  },

  /**
   * @return {String|null} Key of READERS, or null if the attachment isn't a supported file
   */
  getType(attachment) {
    if (!attachment.isFileAttachment()) return null;
    if (attachment.isPDFAttachment()) return "pdf";
    if (attachment.isEPUBAttachment()) return "epub";
    let extension = (attachment.attachmentFilename || "").split(".").pop().toLowerCase();
    return Object.hasOwn(this.READERS, extension) ? extension : null;
  },

  async* read(attachment) {
    let path = await attachment.getFilePathAsync();
    let name = attachment.attachmentFilename.replace(/\.[^.]+$/, "").replace(/_/g, " ");
    for await (let { text, title } of this[this.READERS[this.getType(attachment)]](path, attachment)) {
      yield {
        hasText: !!text.trim(),
        // The file name goes last, since the contents are the better source
        text: `${text.slice(0, this.MAX_CHARS)}\n\n${name}\n`,
        title: `${title}\n${name}`
      };
    }
  },

  async* _readNothing() {
    yield { text: "", title: "" };
  },

  async* _readPDF(_path, attachment) {
    for (let limit of this.PDF_PAGE_LIMITS) {
      let { text, totalPages } = await Zotero.PDFWorker.getFullText(attachment.id, limit);
      text ||= "";
      yield { text, title: text.slice(0, this.TITLE_CHARS) };
      if (totalPages <= limit) return;
    }
  },

  async* _readEPUB(path) {
    const { EPUB } = ChromeUtils.importESModule("chrome://zotero/content/EPUB.mjs");
    let epub = new EPUB(path);
    try {
      let metadata = this._stripTags(await epub.getMetadataRDF());
      let copyrightPage = await epub.getDocumentByReferenceType("copyright-page");
      let body = "";
      for await (let { doc } of epub.getSectionDocuments()) {
        body += this._getDocumentText(doc) + "\n";
        if (body.length > this.MAX_CHARS) break;
      }
      yield {
        text: [metadata, copyrightPage ? this._getDocumentText(copyrightPage) : "", body].join("\n"),
        title: metadata + "\n" + body.slice(0, this.TITLE_CHARS)
      };
    }
    finally {
      epub.close();
    }
  },

  async* _readMarkdown(path) {
    let text = this._decode(await this._readStart(path));
    // Notes and reading lists are full of links to other works, so only front matter,
    // headings and the first line count as the file's own title
    let frontMatter = text.match(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---/)?.[0] || "";
    let headings = text.match(/^(?:#{1,6}[ \t].*|.+(?=\r?\n(?:=+|-{3,})[ \t]*$))/gm) || [];
    let firstLine = text.slice(frontMatter.length).match(/\S.*/)?.[0] || "";
    yield { text, title: [frontMatter, firstLine, ...headings].join("\n") };
  },

  async* _readText(path) {
    let text = this._decode(await this._readStart(path));
    yield { text, title: text.slice(0, 1500) };
  },

  async* _readFB2(path) {
    let bytes = await this._readStart(path);
    let encoding = this._decode(bytes.slice(0, 200), "latin1").match(/encoding=["']([\w-]+)/)?.[1];
    let text = this._stripTags(this._decode(bytes, encoding).replace(/<isbn>/gi, "ISBN "));
    yield { text, title: text.slice(0, this.TITLE_CHARS) };
  },

  /**
   * Mobipocket and Kindle files: https://wiki.mobileread.com/wiki/MOBI
   */
  async* _readMobi(path) {
    let bytes = await IOUtils.read(path);
    let view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let numRecords = view.getUint16(76);
    let getRecord = (i) => {
      let start = view.getUint32(78 + i * 8);
      let end = i + 1 < numRecords ? view.getUint32(78 + (i + 1) * 8) : bytes.length;
      return bytes.subarray(start, end);
    };

    let header = getRecord(0);
    let headerView = new DataView(header.buffer, header.byteOffset, header.byteLength);
    let compression = headerView.getUint16(0);
    let numTextRecords = headerView.getUint16(8);
    let encrypted = headerView.getUint16(12) != 0;
    let isMobi = header.length > 32 && this._decode(header.subarray(16, 20), "latin1") == "MOBI";
    let encoding = isMobi && headerView.getUint32(28) == 65001 ? "utf-8" : "windows-1252";

    let metadata = "";
    let exth = isMobi ? 16 + headerView.getUint32(20) : header.length;
    if (exth + 12 <= header.length && this._decode(header.subarray(exth, exth + 4), "latin1") == "EXTH") {
      let position = exth + 12;
      for (let i = headerView.getUint32(exth + 8); i > 0 && position + 8 <= header.length; i--) {
        let type = headerView.getUint32(position);
        let length = headerView.getUint32(position + 4);
        if (length < 8) break;
        let value = this._decode(header.subarray(position + 8, position + length), encoding);
        if (type == 104) metadata += `ISBN ${value}\n`;
        else if (type == 100 || type == 503) metadata += value + "\n";
        position += length;
      }
    }

    let body = "";
    // 1 is uncompressed and 2 is PalmDOC. The rarer Huffman compression and DRM-protected
    // books are limited to the metadata above.
    if (!encrypted && (compression == 1 || compression == 2)) {
      let chunks = [];
      let size = 0;
      for (let i = 1; i <= numTextRecords && i < numRecords && size < this.MAX_BYTES; i++) {
        let chunk = compression == 2 ? this._decompressPalmDOC(getRecord(i)) : getRecord(i);
        chunks.push(chunk);
        size += chunk.length;
      }
      let joined = new Uint8Array(size);
      let offset = 0;
      for (let chunk of chunks) {
        joined.set(chunk, offset);
        offset += chunk.length;
      }
      body = this._stripTags(this._decode(joined, encoding));
    }
    yield { text: metadata + body, title: metadata + body.slice(0, this.TITLE_CHARS) };
  },

  _decompressPalmDOC(input) {
    let output = [];
    for (let i = 0; i < input.length;) {
      let byte = input[i++];
      if (byte >= 1 && byte <= 8) {
        while (byte-- && i < input.length) output.push(input[i++]);
      }
      else if (byte < 0x80) {
        output.push(byte);
      }
      else if (byte >= 0xC0) {
        output.push(0x20, byte ^ 0x80);
      }
      else {
        let pair = (byte << 8 | input[i++]) & 0x3FFF;
        let distance = pair >> 3;
        if (!distance || distance > output.length) continue;
        for (let n = (pair & 7) + 3; n > 0; n--) output.push(output[output.length - distance]);
      }
    }
    return Uint8Array.from(output);
  },

  _readStart(path) {
    return IOUtils.read(path, { maxBytes: this.MAX_BYTES });
  },

  _decode(bytes, encoding = "utf-8") {
    if (bytes[0] == 0xFF && bytes[1] == 0xFE) encoding = "utf-16le";
    else if (bytes[0] == 0xFE && bytes[1] == 0xFF) encoding = "utf-16be";
    try {
      return new TextDecoder(encoding).decode(bytes);
    }
    catch (e) {
      return new TextDecoder().decode(bytes);
    }
  },

  _stripTags(markup) {
    return markup
      .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]*>/g, "\n")
      .replace(/&nbsp;|&#160;/g, " ")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  },

  _getDocumentText(doc) {
    let root = doc.querySelector("body") || doc.documentElement;
    let walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
    let parts = [];
    while (walker.nextNode()) parts.push(walker.currentNode.nodeValue);
    return parts.join("\n");
  }
};
