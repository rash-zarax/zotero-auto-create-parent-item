/* global Zotero, Services, TextExtractor, IdentifierFinder */

const FTL_FILE = "auto-create-parent-item.ftl";
const QUEUE_ID = "auto-create-parent-item";
const PREF_AUTO = "extensions.auto-create-parent-item.autoCreate";
const MAX_LOOKUPS = 8;
// Let whatever added a file finish with it (e.g. give it a parent) before acting on it
const AUTO_DELAY = 3000;

var notifierID = null;
var progressQueue = null;
var timers = new Set();
// Jobs are { attachment, auto }. Automatic ones run without the progress window.
var jobs = [];
var currentJob = null;

function install() {}
function uninstall() {}

async function startup({ id, rootURI }) {
  for (let file of ["extract.js", "identifiers.js"]) {
    Services.scriptloader.loadSubScript(rootURI + file, globalThis);
  }
  await Zotero.uiReadyPromise;

  progressQueue = Zotero.ProgressQueues.get(QUEUE_ID) || Zotero.ProgressQueues.create({
    id: QUEUE_ID,
    title: "recognizePDF.title",
    columns: ["recognizePDF.attachmentName.label", "recognizePDF.itemName.label"]
  });
  progressQueue.addListener("cancel", cancelManualJobs);

  for (let window of Zotero.getMainWindows()) onMainWindowLoad({ window });

  // Zotero removes the settings pane and the menu itself when the plugin shuts down
  Zotero.PreferencePanes.register({
    pluginID: id,
    src: rootURI + "preferences.xhtml",
    label: "Auto-create Parent Item",
    image: rootURI + "icons/logo.svg"
  });
  Zotero.MenuManager.registerMenu({
    menuID: "auto-create-parent-item-menu",
    pluginID: id,
    target: "main/library/item",
    menus: [{
      menuType: "menuitem",
      l10nID: "auto-create-parent-item-menu",
      icon: rootURI + "icons/menu.svg",
      darkIcon: rootURI + "icons/menu-dark.svg",
      onShowing: (_event, context) => context.setVisible((context.items || []).some(isEligible)),
      onCommand: (_event, context) => createManually((context.items || []).filter(isEligible))
    }]
  });

  notifierID = Zotero.Notifier.registerObserver({ notify: onNotify }, ["item"], QUEUE_ID);
}

function shutdown() {
  if (notifierID) Zotero.Notifier.unregisterObserver(notifierID);
  for (let timer of timers) clearTimeout(timer);
  jobs = [];
  progressQueue?.removeListener("cancel", cancelManualJobs);
  for (let window of Zotero.getMainWindows()) onMainWindowUnload({ window });
}

function onMainWindowLoad({ window }) {
  window.MozXULElement.insertFTLIfNeeded(FTL_FILE);
}

function onMainWindowUnload({ window }) {
  window.document.querySelector(`link[href="${FTL_FILE}"]`)?.remove();
}

function isEligible(item) {
  return item.isAttachment()
    && item.isTopLevelItem()
    && !item.deleted
    && TextExtractor.getType(item) !== null
    && Zotero.Libraries.get(item.libraryID).editable;
}

function createManually(attachments) {
  for (let attachment of attachments) {
    if (currentJob?.attachment == attachment) continue;
    // A manual request replaces a waiting automatic one, so that its result is shown
    jobs = jobs.filter(job => job.attachment != attachment);
    jobs.push({ attachment, auto: false });
    progressQueue.addRow(attachment);
  }
  progressQueue.getDialog().open();
  runJobs();
}

function cancelManualJobs() {
  jobs = jobs.filter(job => job.auto);
}

function onNotify(event, _type, ids) {
  if (event != "add" || !Zotero.Prefs.get(PREF_AUTO, true)) return;
  // Items downloaded by sync are marked as synced. The computer they were added on
  // takes care of them, and doing it here as well would create duplicates.
  let added = Zotero.Items.get(ids).filter(item => item && !item.synced && isEligible(item));
  if (!added.length) return;

  let timer = setTimeout(() => {
    timers.delete(timer);
    for (let attachment of added) {
      if (currentJob?.attachment == attachment || jobs.some(job => job.attachment == attachment)) continue;
      jobs.push({ attachment, auto: true });
    }
    runJobs();
  }, AUTO_DELAY);
  timers.add(timer);
}

async function runJobs() {
  if (currentJob) return;
  while ((currentJob = jobs.shift())) {
    let { attachment, auto } = currentJob;
    let update = (status, message) => {
      if (!auto) progressQueue.updateRow(attachment.id, status, message);
    };
    update(Zotero.ProgressQueue.ROW_PROCESSING, Zotero.getString("general.processing"));
    try {
      let result = await createParent(attachment, auto);
      Zotero.debug("Auto-create Parent Item: " + result);
      update(Zotero.ProgressQueue.ROW_SUCCEEDED, result);
    }
    catch (e) {
      Zotero.debug(`Auto-create Parent Item: ${attachment.libraryKey}: ${e}`);
      if (!(e instanceof NoMatchError)) Zotero.logError(e);
      update(Zotero.ProgressQueue.ROW_FAILED, e.message || String(e));
    }
  }
}

// An expected outcome that is reported to the user but isn't a malfunction
class NoMatchError extends Error {}

/**
 * @param {Zotero.Item} attachment
 * @param {Boolean} verifiedOnly - Don't use a record whose title isn't found in the file
 * @return {Promise<String>} Description of the result
 */
async function createParent(attachment, verifiedOnly) {
  await waitForZoteroRecognition(attachment);
  // Things may have changed while this was waiting its turn
  if (!Zotero.Items.exists(attachment.id) || !isEligible(attachment)) {
    throw new NoMatchError("This file already has a parent item or is no longer available");
  }
  if (!await attachment.getFilePathAsync()) {
    throw new NoMatchError("The file is not on this computer");
  }

  let { match, tried, content } = await findRecord(attachment);
  if (match && (match.verified || !verifiedOnly)) {
    let parent = new Zotero.Item();
    parent.libraryID = attachment.libraryID;
    parent.fromJSON(match.record);
    await attach(attachment, parent);
    let label = `${match.type} ${match.value}: ${parent.getField("title")}`;
    return match.verified ? label : `Please check – ${label}`;
  }

  let recognized = content.hasText && await recognizeWithZotero(attachment, content);
  if (recognized) {
    try {
      await attach(attachment, recognized);
    }
    catch (e) {
      await recognized.eraseTx();
      throw e;
    }
    return `Zotero lookup: ${recognized.getField("title")}`;
  }

  if (tried.length) {
    throw new NoMatchError(`No matching record for ${tried.map(c => `${c.type} ${c.value}`).join(", ")}`);
  }
  if (!content.hasText) {
    throw new NoMatchError(TextExtractor.getType(attachment) == "pdf"
      ? "No readable text – this looks like a scanned PDF that needs OCR"
      : "No readable text, and no ISBN in the file name");
  }
  throw new NoMatchError("No ISBN, DOI, arXiv ID or PMID found");
}

/**
 * Zotero has its own automatic recognition of new PDFs and EPUBs. Let it finish first if it is
 * working on this file, since two parents would be created otherwise.
 */
async function waitForZoteroRecognition(attachment) {
  let isBusy = () => Zotero.ProgressQueues.get("recognize")?.getRows().some(row =>
    row.id == attachment.id && row.status <= Zotero.ProgressQueue.ROW_PROCESSING);
  while (isBusy()) await Zotero.Promise.delay(500);
}

async function findRecord(attachment) {
  let tried = [];
  let unverified = null;
  let content;
  for await (content of TextExtractor.read(attachment)) {
    for (let candidate of IdentifierFinder.find(content.text, Zotero.Utilities)) {
      if (tried.length >= MAX_LOOKUPS) break;
      if (tried.some(c => c.type == candidate.type && c.value == candidate.value)) continue;
      tried.push(candidate);

      let record = await lookUp(candidate);
      if (!record) continue;
      if (IdentifierFinder.titleMatches(record.title, content, candidate.type)) {
        return { match: { ...candidate, record, verified: true }, tried, content };
      }
      // A catalogue may hold a translated or transliterated title, so an ISBN is still
      // good evidence. A DOI with an unrelated title is most likely a citation. Next to
      // other identifiers, an ISBN may be that of a containing volume.
      if (tried.every(c => c.type == "ISBN")) unverified ||= { ...candidate, record, verified: false };
    }
    if (unverified) break;
  }
  return { match: unverified, tried, content };
}

/**
 * Zotero's own recognizer can identify some PDFs and EPUBs from their title and authors.
 *
 * @return {Promise<Zotero.Item|null>} Saved item
 */
async function recognizeWithZotero(attachment, content) {
  if (!Zotero.RecognizeDocument.canRecognize(attachment)) return null;
  let item;
  try {
    item = await Zotero.RecognizeDocument._recognize(attachment);
  }
  catch (e) {
    Zotero.debug("Auto-create Parent Item: Zotero recognition failed: " + e);
  }
  if (!item) return null;
  if (IdentifierFinder.titleMatches(item.getField("title"), content)) return item;
  // It can pick up a DOI that the file merely cites
  await item.eraseTx();
  return null;
}

/**
 * @return {Promise<Object|null>} Item JSON, not yet saved to the library
 */
async function lookUp(candidate) {
  let record = await lookUpWithTranslators(candidate);
  if (!record && candidate.type == "ISBN") record = await lookUpInOpenLibrary(candidate.value);
  return record;
}

async function lookUpWithTranslators({ type, value }) {
  let translate = new Zotero.Translate.Search();
  translate.setIdentifier({ [type]: value });
  try {
    let translators = await translate.getTranslators();
    if (!translators.length) return null;
    translate.setTranslator(translators);
    let [record] = await translate.translate({ libraryID: false, saveAttachments: false });
    if (!record) return null;
    record.tags = Zotero.Prefs.get("automaticTags")
      ? (record.tags || []).map(tag => ({ tag: typeof tag == "string" ? tag : tag.tag, type: 1 }))
      : [];
    return record;
  }
  catch (e) {
    Zotero.debug(`Auto-create Parent Item: lookup of ${type} ${value} failed: ${e}`);
    return null;
  }
}

// Zotero's ISBN catalogues are mostly national libraries and miss many books
async function lookUpInOpenLibrary(isbn) {
  let key = "ISBN:" + isbn;
  try {
    let { response } = await Zotero.HTTP.request(
      "GET",
      `https://openlibrary.org/api/books?bibkeys=${key}&format=json&jscmd=data`,
      { responseType: "json", timeout: 15000, errorDelayMax: 0 }
    );
    let book = response?.[key];
    if (!book?.title) return null;
    return {
      itemType: "book",
      title: book.subtitle ? `${book.title}: ${book.subtitle}` : book.title,
      creators: (book.authors || []).map(a => Zotero.Utilities.cleanAuthor(a.name, "author")),
      publisher: book.publishers?.[0]?.name || "",
      place: book.publish_places?.[0]?.name || "",
      date: book.publish_date || "",
      numPages: String(book.number_of_pages || ""),
      ISBN: isbn,
      libraryCatalog: "Open Library",
      tags: []
    };
  }
  catch (e) {
    Zotero.debug(`Auto-create Parent Item: Open Library lookup of ${isbn} failed: ${e}`);
    return null;
  }
}

async function attach(attachment, parent) {
  await waitForZoteroRecognition(attachment);
  await Zotero.DB.executeTransaction(async () => {
    if (attachment.parentItemID) throw new NoMatchError("This file already has a parent item");
    for (let collectionID of attachment.getCollections()) parent.addToCollection(collectionID);
    await parent.save();
    attachment.parentID = parent.id;
    await attachment.save();
  });

  // The parent exists by now, so a file that can't be renamed isn't a failure
  try {
    if (!Zotero.Attachments.shouldAutoRenameAttachment(attachment)) return;
    let baseName = Zotero.Attachments.getFileBaseNameFromItem(parent, {
      attachmentTitle: attachment.getField("title")
    });
    let extension = Zotero.Attachments.getCorrectFileExtension(attachment);
    let renamed = await attachment.renameAttachmentFile(
      baseName + (extension ? "." + extension : ""),
      { overwrite: false, unique: true }
    );
    if (renamed !== true) throw new Error("Could not rename " + attachment.attachmentFilename);
    attachment.setAutoAttachmentTitle();
    await attachment.saveTx();
  }
  catch (e) {
    Zotero.logError(e);
  }
}
