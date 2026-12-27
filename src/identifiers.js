/* Pure text logic: finds identifiers and checks the titles they resolve to. */
var IdentifierFinder = {
  // A "References" line before this point is a table-of-contents entry, not the list itself
  MIN_REFERENCES_POSITION: 3000,

  /**
   * @param {String} text
   * @param {Object} utilities - Zotero.Utilities (cleanDOI, cleanISBN)
   * @return {{type: String, value: String}[]} Best candidates first. Identifiers of a
   *     specific work come before ISBNs, because a chapter or conference paper often
   *     also prints the ISBN of the volume containing it.
   */
  find(text, utilities) {
    text = this._beforeReferences(text.normalize("NFKC"));
    let found = new Map();
    let add = (type, value) => {
      if (value) found.set(`${type}:${value.toLowerCase()}`, { type, value });
    };

    for (let m of text.matchAll(/\b10\.\d{4,9}\/(\s?)[^\s"<>]+/g)) {
      let raw = m[0].replace(/\s/, "");
      // A DOI wrapped at the end of a line usually breaks after punctuation
      let next = text.slice(m.index + m[0].length).match(/^[ \t]*\r?\n[ \t]*([^\s"<>]+)/);
      if (next && /[-._\/]$/.test(raw)) add("DOI", this._cleanDOI(raw + next[1], utilities));
      add("DOI", this._cleanDOI(raw, utilities));
    }
    for (let m of text.matchAll(/\barXiv\s*:\s*(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})/gi)) {
      add("arXiv", m[1]);
    }
    for (let m of text.matchAll(/\bPMID\s*:?\s*(\d{5,8})\b/gi)) add("PMID", m[1]);

    // Any valid 978/979 number is an ISBN, but ten digits could be anything (a phone
    // number, say), so those must follow the word "ISBN".
    let plain = text.replace(/[\u00AD\u2010-\u2015\u2043\u2212]/g, "-");
    let isbns = [
      ...plain.matchAll(/ISBN(?:[-\s]?1[03]\b)?[^\d]{0,30}?((?:97[89][\s-]*)?(?:\d[\s-]*){9}[\dX])(?!-?\d)/gi),
      ...plain.matchAll(/(?<!\d)(97[89][\s-]*(?:\d[\s-]*){9}\d)(?!\d)/g)
    ].sort((a, b) => a.index - b.index);
    for (let m of isbns) add("ISBN", utilities.cleanISBN(m[1]));

    return [...found.values()];
  },

  /**
   * Check that a record found online describes this file. A DOI, arXiv ID or PMID may belong
   * to a cited work, so its title has to appear where the file's own title would be.
   *
   * @param {String} title - Title from the record
   * @param {{text: String, title: String}} content - From TextExtractor
   * @param {String} type - Identifier type
   */
  titleMatches(title, content, type) {
    let words = value => value.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    let region = type == "ISBN" ? content.text : content.title;
    let available = new Set(words(region));
    let matches = value => {
      let titleWords = words(value).filter(w => w.length > 2);
      return titleWords.length > 0
        && titleWords.filter(w => available.has(w)).length / titleWords.length >= 0.7;
    };
    title = String(title || "").replace(/<[^>]+>/g, "");
    // Catalogues add subtitles and edition statements that the book words differently
    return matches(title) || (type == "ISBN" && matches(title.split(/[:;,(\u2013\u2014]/)[0]));
  },

  _beforeReferences(text) {
    let heading = text.search(/^[ \t#*]*(?:\d+\.?[ \t]+)?(?:references|bibliography|works cited|literature cited)[ \t*:]*$/im);
    return heading > this.MIN_REFERENCES_POSITION ? text.slice(0, heading) : text;
  },

  _cleanDOI(raw, utilities) {
    let doi = utilities.cleanDOI(raw);
    if (!doi) return null;
    for (let previous; previous != doi;) {
      previous = doi;
      doi = doi.replace(/[.,;:'’”*]+$/, "");
      for (let [open, close] of ["()", "[]", "{}"]) {
        if (doi.endsWith(close) && doi.split(close).length > doi.split(open).length) doi = doi.slice(0, -1);
      }
    }
    return doi;
  }
};
