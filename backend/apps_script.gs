/**
 * Cabinet Designer — single backend for the website + app.
 *
 * Handles these actions, routed by the `action` POST field:
 *   - request   (request.html)   -> "Requests" sheet + email
 *   - contact   (contact form)   -> "Contacts" sheet + email
 *   - subscribe (newsletter form) -> "Subscribers" sheet + confirmation
 *                                   email (see "News board + newsletter")
 *   - activate  (activate.html / in-app "Activate online")
 *                                -> saves the uploaded file to Drive,
 *                                   logs it in "Activations", emails it to you
 *   - grant     (in-app demo cap) -> "DemoCounters" sheet, RSA-signed reply
 *   - telemetry (in-app, Full and Demo, consent-gated)
 *                                -> "Telemetry" sheet (one row per event) +
 *                                   "Clients" sheet (one row per installation)
 *   - telemetry_delete (in-app, consent withdrawn)
 *                                -> erases that installation's rows
 *   - telemetry_unlink (in-app, licence link turned off)
 *                                -> blanks the licence code on its rows
 *   - news_release (packaging/rilascia_sito.py, owner only, shared secret)
 *                                -> adds / updates the release's row in "News"
 *
 * GET requests serve the public news board (?news=1, JSON for news.html) and
 * the newsletter's confirm / unsubscribe pages (?nl=confirm|unsubscribe).
 *
 * Plus owner notifications on Telegram (downloads of the installers, new
 * installations and installed updates): see "Telegram notifications" below.
 *
 * DEPLOY (do this logged in as cabinetdesigner.global@gmail.com):
 *   1. Create a Google Sheet, e.g. "Cabinet Designer — Backend".
 *   2. Extensions -> Apps Script. Paste this file. Save.
 *   3. Deploy -> New deployment -> type "Web app".
 *        Execute as: Me (cabinetdesigner.global@gmail.com)
 *        Who has access: Anyone
 *      Authorize when prompted.
 *   4. Copy the Web app URL (https://script.google.com/macros/s/.../exec)
 *      and paste it into the `action="..."` of request.html and activate.html,
 *      and into ENDPOINT in the in-app activation code.
 */

var NOTIFY_EMAIL   = 'cabinetdesigner.global@gmail.com';
var DRIVE_FOLDER   = 'Cabinet Designer — Activations';
var MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var p = (e && e.parameter) || {};
    var action = p.action || 'request';
    if (action === 'grant')     return handleGrant_(p);
    if (action === 'telemetry') return handleTelemetry_(p);
    if (action === 'telemetry_delete') return handleTelemetryDelete_(p);
    if (action === 'telemetry_unlink') return handleTelemetryUnlink_(p);
    if (action === 'activate')  return handleActivate_(p);
    if (action === 'license_alert') return handleLicenseAlert_(p);
    if (action === 'contact')   return handleContact_(p);
    if (action === 'subscribe') return handleSubscribe_(p);
    if (action === 'news_release') return handleNewsRelease_(p);
    // request.html posts no action at all; any OTHER unknown action (e.g. a
    // newer app calling a handler this deployment lacks) must not become a
    // blank licence request + e-mail.
    if (action !== 'request') return textOut_('ERROR: unknown action');
    return handleRequest_(p);
  } catch (err) {
    return textOut_('ERROR: ' + err);
  } finally {
    lock.releaseLock();
  }
}

// The public news board, the newsletter's confirm / unsubscribe pages, and
// a simple health check when opened in a browser. Nothing here records
// anything about who asks: the web app is public.
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.news) return newsOut_();
  if (p.nl === 'confirm' || p.nl === 'unsubscribe') return newsletterPage_(p.nl, p.t);
  return textOut_('Cabinet Designer backend is running.');
}

/* ---------- actions ---------- */

function handleRequest_(p) {
  appendRow_('Requests',
    ['Timestamp', 'Name', 'Company', 'Email', 'Country', 'Plan', 'Message'],
    [new Date(), p.name, p.company, p.email, p.country, p.plan, p.message]);

  MailApp.sendEmail({
    to: NOTIFY_EMAIL,
    subject: 'New license request — ' + (p.plan || '') + ' — ' + (p.name || ''),
    replyTo: p.email || NOTIFY_EMAIL,
    body: field_('Name', p.name) + field_('Company', p.company) + field_('Email', p.email) +
          field_('Country', p.country) + field_('Plan', p.plan) + field_('Message', p.message)
  });
  return textOut_('OK');
}

function handleContact_(p) {
  appendRow_('Contacts',
    ['Timestamp', 'Name', 'Email', 'Message'],
    [new Date(), p.name, p.email, p.message]);

  MailApp.sendEmail({
    to: NOTIFY_EMAIL,
    subject: 'Contact form — ' + (p.name || ''),
    replyTo: p.email || NOTIFY_EMAIL,
    body: field_('Name', p.name) + field_('Email', p.email) + field_('Message', p.message)
  });
  return textOut_('OK');
}

function handleActivate_(p) {
  var fileUrl = '';
  var attachments = [];
  if (p.filedata && p.filename) {
    var bytes = Utilities.base64Decode(p.filedata);
    if (bytes.length > MAX_FILE_BYTES) return textOut_('ERROR: file too large');
    var blob = Utilities.newBlob(bytes, 'application/octet-stream', p.filename);
    var folder = getFolder_(DRIVE_FOLDER);
    var stamped = new Date().toISOString().replace(/[:.]/g, '-') + ' — ' +
                  (p.order || 'no-ref') + ' — ' + p.filename;
    var file = folder.createFile(blob.setName(stamped));
    fileUrl = file.getUrl();
    attachments.push(blob);
  }

  appendRow_('Activations',
    ['Timestamp', 'Email', 'Reference', 'Filename', 'Drive link', 'Note'],
    [new Date(), p.email, p.order, p.filename || '', fileUrl, p.note || '']);

  MailApp.sendEmail({
    to: NOTIFY_EMAIL,
    subject: 'ACTIVATION request — ref ' + (p.order || '') + ' — ' + (p.email || ''),
    replyTo: p.email || NOTIFY_EMAIL,
    body: 'Verify the request, then send the license.\n\n' +
          field_('Email', p.email) + field_('Reference', p.order) +
          field_('File', p.filename) + field_('Drive', fileUrl) + field_('Note', p.note),
    attachments: attachments
  });
  // What the person typed into the activation form, for the owner who handles
  // it by hand: the e-mail and the reference are theirs to give, nothing else is added.
  notifyTelegram_('📩 Richiesta di attivazione: ' + String(p.email || '(nessuna e-mail)').slice(0, 120) +
                  (p.order ? ' · riferimento ' + String(p.order).slice(0, 80) : ''));
  return textOut_('OK');
}

/* ---------- licence misuse alert (Full, licence enforcement) ---------- */
/**
 * The client (cabinet_license/alert.py) POSTs, without waiting for the
 * statistics consent (licence enforcement, declared in the EULA, section 3):
 *   action=license_alert, product, kind ("stored" = a licence folder copied
 *   to another PC, seen at startup; "import" = someone else's unlock file
 *   loaded in the activation window), license (short code "XXXXX-XXXXX"),
 *   machine (12-hex one-way tag of the Machine ID), app_version, country.
 * Only for a GENUINE licence (valid signature) on the wrong computer, once
 * per licence + machine + kind. No name, e-mail, hostname or IP: the owner
 * maps the licence code to the customer it was issued to.
 *
 *   "License alerts" -> one row per alert, purged with the statistics
 *                       after RETENTION_MONTHS (purgeOldTelemetry)
 */
var LICENSE_ALERT_HEADER = ['Timestamp', 'Kind', 'License', 'Machine', 'App version', 'Country'];

function handleLicenseAlert_(p) {
  var kind    = (p.kind === 'stored' || p.kind === 'import') ? p.kind : '';
  var license = /^[0-9A-F]{5}-[0-9A-F]{5}$/.test(String(p.license || '')) ? p.license : '';
  var machine = /^[0-9a-f]{12}$/.test(String(p.machine || '')) ? p.machine : '';
  var country = /^[A-Z]{2}$/.test(String(p.country || '')) ? p.country : '';
  var version = /^[0-9][0-9A-Za-z.+-]{0,30}$/.test(String(p.app_version || '')) ? p.app_version : '';
  if (!kind || !license || !machine) return textOut_('ERROR: bad alert');

  var sh = sheet_('License alerts', LICENSE_ALERT_HEADER);
  sh.appendRow([new Date(), kind, license, machine, version, country].map(cell_));

  // How many different computers this licence has turned up on, this one included.
  var machines = {};
  if (sh.getLastRow() > 1) {
    sh.getRange(2, 3, sh.getLastRow() - 1, 2).getValues().forEach(function (r) {
      if (String(r[0]) === license) machines[String(r[1])] = true;
    });
  }
  var count = Object.keys(machines).length;
  notifyTelegram_('⚠️ Licenza ' + license + holderSuffix_(license) + ' su un altro computer: ' +
                  (kind === 'stored' ? 'cartella della licenza copiata'
                                     : 'tentativo di caricare il suo file di sblocco') +
                  ' · ' + count + (count === 1 ? ' computer estraneo' : ' computer estranei') +
                  (version ? ' · ' + version : '') + countryTag_(country));
  return textOut_('OK');
}

/* ---------- usage telemetry (Full and Demo, consent-gated) ---------- */
/**
 * The client (cabinet_services/telemetry_manager.py) POSTs, only with the
 * user's explicit consent:
 *   action=telemetry, product, payload=<JSON string>
 * where payload = { kind:"telemetry", installation_id, consent_version,
 * edition ("full" | "demo"; absent before 5.3), license ("XXXXX-XXXXX" only
 * when the user ticked the separate licence-link option, else ""), country,
 * environment:{app_version, os, os_version, arch, python, language,
 * screen, ram_mb}, launch_count, events:[ {event, ts, feature, duration_s,
 * load_ms, error_type, context, count, rating}, ... ] }.
 *
 * installation_id is a random 32-hex code minted on the user's PC when they
 * consent (never the licence, never hardware); country is the ISO code of the
 * Windows region setting. No IP address, name or e-mail ever reaches here.
 * Clients older than consent version 2 send no id and no country: their rows
 * land in "Telemetry" only, unattributed. Clients that predate the edition
 * field leave "Edition" empty: Full and Demo cannot be told apart there.
 * "License" holds the short licence code (cabinet_license.model.license_code)
 * ONLY for users who opted in; action=telemetry_unlink, installation_id=<id>
 * blanks it on every row of that id when they opt out again.
 *
 *   "Telemetry" -> one row per event (environment repeated: pivot-able)
 *   "Clients"   -> ONE row per installation: first/last use, launch count
 *
 * action=telemetry_delete, installation_id=<id> erases every row of that id
 * (sent by the app when the user withdraws consent). purgeOldTelemetry()
 * drops anything older than RETENTION_MONTHS (install its daily trigger once
 * with installTelemetryTriggers()). buildTelemetryDashboard() (re)creates the
 * "Dashboard" (installations) and "Utilizzo" (how the app is used) sheets.
 * Both are run by hand from the Apps Script editor.
 *
 * Event vocabulary (column "Event"): launch, startup (Load ms), session
 * (Duration s), export_cnc (Feature = app.format, Count = pieces or modules,
 * Load ms), error (Error type + Context = message template, never values),
 * satisfaction (Rating), use (Feature = identifier, Count = times since the
 * last send: menu.*, edit.*, param.*, model.*, hw.*, cnc.warning.*,
 * tutorial.*, export.*, app.*).
 *
 * The sheet stays private: this web app is deployed for "Anyone", so NEVER
 * serve the statistics from doGet.
 */
var RETENTION_MONTHS = 24;
var TELEMETRY_HEADER = ['Timestamp', 'App version', 'OS', 'OS version', 'Arch',
                        'Python', 'Language', 'Screen', 'RAM (MB)', 'Launch count',
                        'Event', 'Feature', 'Duration (s)', 'Load (ms)', 'Error type',
                        'Context', 'Count', 'Event time', 'Installation ID',
                        'Country', 'Rating', 'Edition', 'License'];
var TELEMETRY_ID_COL = 19;  // 'Installation ID' (1-based)
var CLIENTS_HEADER = ['Installation ID', 'Country', 'App version', 'OS',
                      'Language', 'First seen', 'Last seen', 'Launch count',
                      'Consent version', 'Edition', 'License', 'Highest version'];
var CLIENTS_HIGHEST_COL = 12;  // 'Highest version' (1-based)

function handleTelemetry_(p) {
  var payload;
  try {
    payload = JSON.parse(p.payload || '{}');
  } catch (err) {
    return textOut_('ERROR: bad payload');
  }
  var env     = payload.environment || {};
  var launch  = Number(payload.launch_count) || '';
  var events  = payload.events || [];
  var id      = validId_(payload.installation_id);
  var country = /^[A-Z]{2}$/.test(String(payload.country || '')) ? payload.country : '';
  var edition = (payload.edition === 'full' || payload.edition === 'demo') ? payload.edition : '';
  var license = /^[0-9A-F]{5}-[0-9A-F]{5}$/.test(String(payload.license || '')) ? payload.license : '';
  var now     = new Date();

  if (!events.length) {
    // No queued events (unusual) — still log an environment heartbeat row.
    events = [{}];
  }
  var rows = [];
  for (var i = 0; i < events.length && i < 500; i++) {
    var ev = events[i] || {};
    rows.push([
      now, env.app_version, env.os, env.os_version, env.arch, env.python,
      env.language, env.screen, env.ram_mb, launch,
      ev.event, ev.feature, ev.duration_s, ev.load_ms, ev.error_type,
      ev.context, ev.count, eventTime_(ev.ts), id, country, ev.rating, edition,
      license
    ].map(cell_));
  }
  var sh = sheet_('Telemetry', TELEMETRY_HEADER);
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, TELEMETRY_HEADER.length)
    .setValues(rows);

  if (id) {
    upsertClient_(id, country, env, launch, Number(payload.consent_version) || '', now,
                  edition, license);
  }
  return textOut_('OK');
}

function upsertClient_(id, country, env, launch, consentVersion, now, edition, license) {
  var sh = sheet_('Clients', CLIENTS_HEADER);
  var row = findRow_(sh, 1, id);
  if (row) {
    // An update is a version above every one this installation has reported,
    // not a change: one PC may run two versions on the same id (Full and
    // Demo, an old copy beside the new one) and switching between them is
    // not an update. Rows from before the column fall back to 'App version'.
    // Read as displayed: rows written before cell_ kept versions as text hold
    // a TIME ("6.0.1" became 06:00:01, shown "6.00.01"), whose getValue() is a
    // 1899 Date that compared as version 0 — an "update" at every send.
    var highest = versionText_(sh.getRange(row, CLIENTS_HIGHEST_COL).getDisplayValue()) ||
                  versionText_(sh.getRange(row, 3).getDisplayValue());
    var version = versionText_(env.app_version);
    if (version && highest && compareVersions_(version, highest) > 0) {
      notifyTelegram_('🔄 Aggiornamento installato: ' + editionLabel_(edition) + ' ' +
                      highest + ' → ' + version + countryTag_(country) + licenseTag_(license));
    }
    if (version && (!highest || compareVersions_(version, highest) > 0)) highest = version;
    sh.getRange(row, CLIENTS_HIGHEST_COL).setValue(cell_(highest));
    var prevLaunch = Number(sh.getRange(row, 8).getValue()) || 0;
    sh.getRange(row, 2, 1, 4).setValues([[country, env.app_version, env.os,
                                          env.language].map(cell_)]);
    sh.getRange(row, 7, 1, 5).setValues([[now, Math.max(prevLaunch, Number(launch) || 0),
                                          consentVersion, cell_(edition), cell_(license)]]);
  } else {
    sh.appendRow([id, country, env.app_version, env.os, env.language, now, now,
                  launch, consentVersion, edition, license, env.app_version].map(cell_));
    notifyTelegram_('🆕 Nuova installazione: ' + editionLabel_(edition) + ' ' +
                    (env.app_version || '') + countryTag_(country) + licenseTag_(license));
  }
}

/** A version's fields as numbers: "v6.0.1-beta" -> [6, 0, 1]. The ":" and
 *  the zero padding are what a version stored as a time looks like
 *  ("6.00.01", "06:00:01"). */
function versionParts_(v) {
  return String(v || '').trim().replace(/^[vV]/, '').split(/[-+ ]/)[0].split(/[.:,]/)
                         .map(function (x) { return parseInt(x, 10) || 0; });
}

/** "6.0.1" from any of its spellings ("6.00.01", "06:00:01"); "" when absent. */
function versionText_(v) {
  return /^\s*[vV]?\d/.test(String(v || '')) ? versionParts_(v).join('.') : '';
}

/** Numeric, per-field: -1, 0 or 1 ("5.10.0" > "5.9.2"; "5.3" == "5.3.0").
 *  A leading v and any "-beta"/"+build" suffix are ignored. */
function compareVersions_(a, b) {
  var pa = versionParts_(a), pb = versionParts_(b);
  for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
    var d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

function handleTelemetryDelete_(p) {
  var id = validId_(p.installation_id);
  if (!id) return textOut_('ERROR: bad id');
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var clients = ss.getSheetByName('Clients');
  if (clients) {
    var row = findRow_(clients, 1, id);
    if (row) clients.deleteRow(row);
  }
  var tele = ss.getSheetByName('Telemetry');
  if (tele && tele.getLastRow() > 1) {
    var cells = tele.getRange(2, TELEMETRY_ID_COL, tele.getLastRow() - 1, 1)
                    .createTextFinder(id).matchEntireCell(true).findAll();
    var rowsToDelete = cells.map(function (c) { return c.getRow(); })
                            .sort(function (a, b) { return b - a; });
    for (var i = 0; i < rowsToDelete.length; i++) tele.deleteRow(rowsToDelete[i]);
  }
  return textOut_('OK');  // idempotent: an id with no rows is already erased
}

/** The user turned the licence link off: blank "License" on every row of
 *  that installation (its other statistics stay, still pseudonymous). */
function handleTelemetryUnlink_(p) {
  var id = validId_(p.installation_id);
  if (!id) return textOut_('ERROR: bad id');
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var clients = ss.getSheetByName('Clients');
  if (clients) {
    var row = findRow_(clients, 1, id);
    if (row && clients.getLastColumn() >= CLIENTS_HEADER.length) {
      clients.getRange(row, CLIENTS_HEADER.indexOf('License') + 1).setValue('');
    }
  }
  var tele = ss.getSheetByName('Telemetry');
  var col = TELEMETRY_HEADER.indexOf('License') + 1;
  if (tele && tele.getLastRow() > 1 && tele.getLastColumn() >= col) {
    var cells = tele.getRange(2, TELEMETRY_ID_COL, tele.getLastRow() - 1, 1)
                    .createTextFinder(id).matchEntireCell(true).findAll();
    for (var i = 0; i < cells.length; i++) {
      tele.getRange(cells[i].getRow(), col).setValue('');
    }
  }
  return textOut_('OK');  // idempotent
}

/** Daily job: drop rows older than RETENTION_MONTHS. Run by the trigger. */
function purgeOldTelemetry() {
  var cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - RETENTION_MONTHS);
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  // Rows are appended in time order: delete each sheet's leading stale block.
  ['Telemetry', 'License alerts'].forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return;
    var stamps = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    var stale = 0;
    while (stale < stamps.length) {
      var t = asDate_(stamps[stale][0]);
      if (!t || t >= cutoff) break;
      stale++;
    }
    if (stale) sh.deleteRows(2, stale);
  });

  var clients = ss.getSheetByName('Clients');
  if (clients && clients.getLastRow() > 1) {
    var last = clients.getRange(2, 7, clients.getLastRow() - 1, 1).getValues();
    for (var r = last.length - 1; r >= 0; r--) {
      var seen = asDate_(last[r][0]);
      if (seen && seen < cutoff) clients.deleteRow(r + 2);
    }
  }
}

/** Run ONCE from the editor: installs the daily retention purge. */
function installTelemetryTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'purgeOldTelemetry') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('purgeOldTelemetry').timeBased().everyDays(1).atHour(3).create();
}

/**
 * Run from the editor to (re)create the "Dashboard" sheet. Everything in it
 * is a live formula over "Clients", so it never needs re-running for new
 * data — only after editing this function.
 */
function buildTelemetryDashboard() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  sheet_('Clients', CLIENTS_HEADER);
  var sh = ss.getSheetByName('Dashboard') || ss.insertSheet('Dashboard');
  sh.clear();
  sh.getCharts().forEach(function (c) { sh.removeChart(c); });

  // Formulas are parsed with the spreadsheet's locale: an Italian sheet
  // separates arguments with ";". Probe once, then write every formula below
  // with "," and let fx() convert it.
  var sep = argSeparator_(sh);
  var fx = function (f) { return sep === ',' ? f : localizeSeparators_(f); };

  sh.getRange('A1').setValue('Cabinet Designer — statistiche di utilizzo')
    .setFontSize(14).setFontWeight('bold');
  var kpis = [
    ['Installazioni con consenso', '=COUNTA(Clients!A2:A)'],
    ['Attive negli ultimi 7 giorni', '=COUNTIF(Clients!G2:G,">="&(TODAY()-7))'],
    ['Attive negli ultimi 30 giorni', '=COUNTIF(Clients!G2:G,">="&(TODAY()-30))'],
    ['Nuove negli ultimi 30 giorni', '=COUNTIF(Clients!F2:F,">="&(TODAY()-30))'],
    ['Avvii totali', '=SUM(Clients!H2:H)']
  ];
  for (var k = 0; k < kpis.length; k++) {
    sh.getRange(3 + k, 1).setValue(kpis[k][0]).setFontWeight('bold');
    sh.getRange(3 + k, 2).setFormula(fx(kpis[k][1]));
  }

  sh.getRange('A9').setValue('Per Paese').setFontWeight('bold');
  sh.getRange('A10').setFormula(
    fx('=QUERY(Clients!A2:I,"select B, count(A) where A is not null group by B ' +
    'order by count(A) desc label B \'Paese\', count(A) \'Installazioni\'",0)'));
  sh.getRange('D9').setValue('Per versione').setFontWeight('bold');
  sh.getRange('D10').setFormula(
    fx('=QUERY(Clients!A2:I,"select C, count(A) where A is not null group by C ' +
    'order by C desc label C \'Versione\', count(A) \'Installazioni\'",0)'));
  sh.getRange('G9').setValue('Installazioni (una riga ciascuna, ultimo uso in alto)')
    .setFontWeight('bold');
  sh.getRange('G10').setFormula(
    fx('=QUERY(Clients!A2:I,"select A, B, C, H, F, G where A is not null order by G desc ' +
    'label A \'Codice\', B \'Paese\', C \'Versione\', H \'Avvii\', ' +
    'F \'Primo uso\', G \'Ultimo uso\'",0)'));
  sh.getRange('K:L').setNumberFormat('dd/mm/yyyy hh:mm');

  sh.insertChart(sh.newChart()
    .setChartType(Charts.ChartType.GEO)
    .addRange(sh.getRange('A10:B200'))
    .setNumHeaders(1)
    .setOption('title', 'Installazioni per Paese')
    .setPosition(2, 14, 0, 0)
    .build());
  sh.insertChart(sh.newChart()
    .asColumnChart()
    .addRange(sh.getRange('D10:E60'))
    .setNumHeaders(1)
    .setOption('title', 'Installazioni per versione')
    .setOption('legend', { position: 'none' })
    .setPosition(24, 14, 0, 0)
    .build());
  sh.autoResizeColumns(1, 12);
  sh.setColumnWidths(11, 2, 130);  // dates: sized before any data exists

  buildUsageSheet_(ss, fx);
  buildWhenSheet_(ss, fx);
}

/** The "Utilizzo" sheet: how, how much and when the app is used. Every cell
 * is a live formula over "Telemetry" / "Clients". */
function buildUsageSheet_(ss, fx) {
  normalizeTelemetryDates_(sheet_('Telemetry', TELEMETRY_HEADER));
  var sh = ss.getSheetByName('Utilizzo') || ss.insertSheet('Utilizzo');
  sh.clear();
  sh.getCharts().forEach(function (c) { sh.removeChart(c); });
  sh.clearConditionalFormatRules();
  var T = 'Telemetry!';

  sh.getRange('A1').setValue('Cabinet Designer — come viene usato')
    .setFontSize(14).setFontWeight('bold');
  var kpis = [
    ['Avvii', '=COUNTIF(' + T + 'K2:K,"launch")'],
    ['Durata media sessione (min)',
     '=IFERROR(ROUND(AVERAGEIF(' + T + 'K2:K,"session",' + T + 'M2:M)/60,1),"")'],
    ['Avvio medio del programma (s)',
     '=IFERROR(ROUND(AVERAGEIF(' + T + 'K2:K,"startup",' + T + 'N2:N)/1000,1),"")'],
    ['Generazioni CNC', '=COUNTIF(' + T + 'K2:K,"export_cnc")'],
    ['Generazione CNC media (s)',
     '=IFERROR(ROUND(AVERAGEIF(' + T + 'K2:K,"export_cnc",' + T + 'N2:N)/1000,1),"")'],
    ['Installazioni con almeno un programma CNC',
     // ROWS(UNIQUE(...)) and not COUNTUNIQUE: an empty FILTER is #N/A, which
     // COUNTUNIQUE counts as one value instead of failing into IFERROR.
     '=IFERROR(ROWS(UNIQUE(FILTER(' + T + 'S2:S,' + T + 'K2:K="export_cnc",' + T + 'S2:S<>""))),0)'],
    ['Installazioni ancora in uso 30 giorni dopo la prima volta',
     '=SUMPRODUCT((Clients!A2:A<>"")*(Clients!G2:G-Clients!F2:F>=30))'],
    ['Errori mostrati (distinti per sessione)', '=COUNTIF(' + T + 'K2:K,"error")']
  ];
  for (var k = 0; k < kpis.length; k++) {
    sh.getRange(3 + k, 1).setValue(kpis[k][0]).setFontWeight('bold');
    sh.getRange(3 + k, 2).setFormula(fx(kpis[k][1]));
  }

  var Q = 'Telemetry!A2:U';
  var tables = [
    ['A13', 'Funzioni più usate (menu, modifiche, parametri)',
     "select L, sum(Q) where K = 'use' and not L starts with 'model.' " +
     "and not L starts with 'hw.' and not L starts with 'cnc.warning.' " +
     "and not L starts with 'tutorial.' group by L order by sum(Q) desc limit 60 " +
     "label L 'Funzione', sum(Q) 'Volte'"],
    ['D13', 'Come sono fatti i mobili mandati in macchina',
     "select L, sum(Q) where K = 'use' and (L starts with 'model.' or L starts with 'hw.') " +
     "group by L order by sum(Q) desc limit 80 " +
     "label L 'Costruzione / ferramenta', sum(Q) 'Generazioni'"],
    ['G13', 'Generazioni CNC per app e formato',
     "select L, count(K), avg(Q) where K = 'export_cnc' group by L order by count(K) desc " +
     "label L 'App.formato', count(K) 'Generazioni', avg(Q) 'Pezzi medi'"],
    ['G27', 'Avvisi CNC',
     "select L, sum(Q) where K = 'use' and L starts with 'cnc.warning.' group by L " +
     "order by sum(Q) desc limit 40 label L 'Avviso', sum(Q) 'Volte'"],
    ['K13', 'Tutorial (avviati, completati, abbandonati al passo)',
     "select L, sum(Q) where K = 'use' and L starts with 'tutorial.' group by L " +
     "order by L limit 60 label L 'Tutorial', sum(Q) 'Volte'"],
    ['N13', 'Errori mostrati',
     "select O, P, count(K) where K = 'error' group by O, P order by count(K) desc limit 40 " +
     "label O 'Tipo', P 'Messaggio (senza valori)', count(K) 'Volte'"]
  ];
  for (var t = 0; t < tables.length; t++) {
    var cell = sh.getRange(tables[t][0]);
    sh.getRange(cell.getRow() - 1, cell.getColumn()).setValue(tables[t][1])
      .setFontWeight('bold');
    cell.setFormula(fx('=QUERY(' + Q + ',"' + tables[t][2] + '",0)'));
  }

  sh.setColumnWidth(1, 320);
  sh.setColumnWidth(4, 280);
  sh.setColumnWidth(7, 170);
  sh.setColumnWidth(11, 260);
  sh.setColumnWidth(14, 140);
  sh.setColumnWidth(15, 420);
}

/** A sheet value as a Date: real dates, or the text form an older build of
 * this script wrote ("Sun Oct 11 2026 16:42:28 GMT+0200 ..."); else null. */
function asDate_(v) {
  if (v instanceof Date) return v;
  if (!v) return null;
  var d = new Date(String(v));
  return isNaN(d.getTime()) ? null : d;
}

/** The "Quando" sheet: launches by hour of the user's own day x weekday,
 * and launches per day. */
function buildWhenSheet_(ss, fx) {
  var sh = ss.getSheetByName('Quando') || ss.insertSheet('Quando');
  sh.clear();
  sh.getCharts().forEach(function (c) { sh.removeChart(c); });
  sh.clearConditionalFormatRules();
  var Q = 'Telemetry!A2:U';

  sh.getRange('A1').setValue('Cabinet Designer — quando viene usato')
    .setFontSize(14).setFontWeight('bold');
  // When: launches by hour of the user's own day x weekday. One formula per
  // cell (HOUR/WEEKDAY) rather than a QUERY pivot: QUERY decides by the
  // column's format whether "Event time" is a date or a date-time, and
  // hour() fails on a plain date.
  sh.getRange('A3').setValue('Avvii per ora del giorno (ora del cliente) e giorno della settimana')
    .setFontWeight('bold');
  sh.getRange('A4:H4').setValues([['Ora', 'dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab']])
    .setFontWeight('bold');
  var grid = [];
  for (var h = 0; h < 24; h++) {
    var row = [h];
    for (var d = 1; d <= 7; d++) {
      row.push(fx('=SUMPRODUCT((Telemetry!$K$2:$K="launch")*(Telemetry!$R$2:$R<>"")*' +
                  '(HOUR(Telemetry!$R$2:$R)=' + h + ')*(WEEKDAY(Telemetry!$R$2:$R)=' + d + '))'));
    }
    grid.push(row);
  }
  sh.getRange('A5:A28').setValues(grid.map(function (r) { return [r[0]]; }));
  sh.getRange('B5:H28').setFormulas(grid.map(function (r) { return r.slice(1); }));
  sh.setConditionalFormatRules([SpreadsheetApp.newConditionalFormatRule()
    .setGradientMinpoint('#ffffff').setGradientMaxpoint('#1a73e8')
    .setRanges([sh.getRange('B5:H28')]).build()]);

  // How much over time: launches per day.
  sh.getRange('K3').setValue('Avvii per giorno').setFontWeight('bold');
  sh.getRange('K4').setFormula(fx('=QUERY(' + Q + ',"select toDate(R), count(K) ' +
    "where K = 'launch' and R is not null group by toDate(R) order by toDate(R) " +
    "label toDate(R) 'Giorno', count(K) 'Avvii'" + '",0)'));
  sh.insertChart(sh.newChart()
    .asLineChart()
    .addRange(sh.getRange('K4:L1000'))
    .setNumHeaders(1)
    .setOption('title', 'Avvii per giorno')
    .setOption('legend', { position: 'none' })
    .setPosition(3, 14, 0, 0)
    .build());

  sh.setColumnWidth(11, 110);
}

/**
 * Older builds of this script stored "Timestamp" (column A, briefly) and
 * "Event time" (column R, always) as text. QUERY types a column by its
 * majority, so text there would break hour()/toDate(): turn them into real
 * dates once. Idempotent — a Date stays a Date.
 */
function normalizeTelemetryDates_(sh) {
  var rows = sh.getLastRow() - 1;
  if (rows < 1) rows = 0;
  [1, 18].forEach(function (col) {
    if (!rows) return;
    var range = sh.getRange(2, col, rows, 1);
    var values = range.getValues();
    var changed = false;
    for (var i = 0; i < values.length; i++) {
      var v = values[i][0];
      if (v && !(v instanceof Date)) {
        var d = asDate_(v);
        values[i][0] = d || '';
        changed = true;
      }
    }
    if (changed) range.setValues(values);
  });
  // Whole columns, so the rows appended later inherit it too.
  sh.getRange('A:A').setNumberFormat('dd/mm/yyyy hh:mm:ss');
  sh.getRange('R:R').setNumberFormat('dd/mm/yyyy hh:mm:ss');
}

/** "," or ";": whichever argument separator this spreadsheet's locale parses. */
function argSeparator_(sh) {
  var probe = sh.getRange('Z1');
  probe.setFormula('=SUM(1,2)');
  SpreadsheetApp.flush();
  var ok = probe.getValue() === 3;
  probe.clearContent();
  return ok ? ',' : ';';
}

/** Commas outside double-quoted strings become ";" (the query text keeps its own). */
function localizeSeparators_(f) {
  var out = '', inQuote = false;
  for (var i = 0; i < f.length; i++) {
    var ch = f.charAt(i);
    if (ch === '"') inQuote = !inQuote;
    out += (ch === ',' && !inQuote) ? ';' : ch;
  }
  return out;
}

function sheet_(name, header) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.appendRow(header);
  } else if (sh.getLastColumn() < header.length) {
    // An older header (columns appended since): extend it in place.
    sh.getRange(1, 1, 1, header.length).setValues([header]);
  }
  return sh;
}

function findRow_(sh, col, value) {
  if (sh.getLastRow() < 2) return 0;
  var hit = sh.getRange(2, col, sh.getLastRow() - 1, 1)
              .createTextFinder(value).matchEntireCell(true).findNext();
  return hit ? hit.getRow() : 0;
}

/** The client's local "2026-10-11T16:42:28" as a Date (hour and weekday are
 * the user's own), or "" when absent/unreadable. */
function eventTime_(ts) {
  if (!ts) return '';
  var d = new Date(String(ts));
  return isNaN(d.getTime()) ? '' : d;
}

function validId_(v) {
  v = String(v || '');
  return /^[0-9a-f]{32}$/.test(v) ? v : '';
}

/** A cell value from untrusted input: no formulas, bounded length, and a
 * string stays the string it is — the sheet would read "6.0.1" or "3.11.9"
 * as a time and "12e34" as a number, so anything starting with a digit is
 * written as text too (the apostrophe is not part of the value). */
function cell_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean' || v instanceof Date) return v;
  v = String(v).slice(0, 200);
  return /^[=+\-@0-9]/.test(v) ? "'" + v : v;
}

/**
 * Run ONCE from the editor after pasting this version: the versions written
 * before cell_ kept them as text ("App version", "Highest version" in
 * Clients; "App version", "OS version", "Python" in Telemetry) became times
 * or numbers. Rewrites each such cell as the text it was ("06:00:01" ->
 * "6.0.1"). Idempotent: text cells are left alone.
 */
function fixVersionCells() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var fixed = 0;
  [['Clients', [3, CLIENTS_HIGHEST_COL]], ['Telemetry', [2, 4, 6]]].forEach(function (spec) {
    var sh = ss.getSheetByName(spec[0]);
    if (!sh || sh.getLastRow() < 2) return;
    spec[1].forEach(function (col) {
      var range = sh.getRange(2, col, sh.getLastRow() - 1, 1);
      var values = range.getValues(), shown = range.getDisplayValues();
      var out = [], changed = false;
      for (var i = 0; i < values.length; i++) {
        var v = values[i][0];
        if (v instanceof Date || typeof v === 'number') {
          out.push(["'" + versionText_(shown[i][0])]);
          changed = true;
          fixed++;
        } else {
          out.push([v]);
        }
      }
      if (changed) range.setValues(out);
    });
  });
  console.log('Celle di versione riscritte come testo: ' + fixed);
}

/* ---------- online demo gating (Maestro export cap) ---------- */
/**
 * Server-authoritative Demo cap for Maestro (.xcs) exports.
 *
 * The client (cabinet_designer/demo_online.py) POSTs:
 *   action=grant, op=peek|consume, product, machine, gen, nonce
 * We look the machine up in the "DemoCounters" sheet, optionally increment
 * (consume), and return an RSA-SHA256 SIGNED reply so the client can trust it:
 *   { ok, machine, gen, nonce, op, used, limit, exp, sig }
 * where sig = base64url( RSASSA-PKCS1-v1.5(SHA-256) ) over the exact string
 *   grant-v1:{machine}:{gen}:{nonce}:{op}:{used}:{limit}:{exp}
 *
 * SETUP (once):
 *   1. Run packaging/genera_grant_keys.py on your PC.
 *   2. Project Settings -> Script properties -> add:
 *        GRANT_PRIVATE_PEM = <contents of packaging/grant_private_key.pem>
 *   3. (optional) GRANT_RESET_SECRET = <a long random string> to allow resets.
 * The private key stays here (Google's servers), never in the client bundle.
 */
var DEMO_LIMIT     = 5;
var GRANT_TTL_SECS = 300;              // reply validity window (anti-replay)

function handleGrant_(p) {
  var pem = PropertiesService.getScriptProperties().getProperty('GRANT_PRIVATE_PEM');
  if (!pem) return jsonOut_({ ok: false, error: 'server not configured' });

  var machine = String(p.machine || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  var gen     = parseInt(p.gen, 10); if (isNaN(gen)) gen = 0;
  var nonce   = String(p.nonce || '');
  var op      = String(p.op || 'peek');
  if (!machine) return jsonOut_({ ok: false, error: 'bad request' });

  // Owner-triggered reset: op=reset with the shared secret zeroes the machine.
  // Checked BEFORE the peek/consume coercion below.
  if (op === 'reset') {
    var secret = PropertiesService.getScriptProperties().getProperty('GRANT_RESET_SECRET');
    if (!secret || String(p.secret || '') !== secret) {
      return jsonOut_({ ok: false, error: 'forbidden' });
    }
    setCount_(machine, 0);
    return jsonOut_({ ok: true, used: 0, limit: DEMO_LIMIT });
  }

  if (!nonce) return jsonOut_({ ok: false, error: 'bad request' });
  if (op !== 'peek' && op !== 'consume') op = 'peek';

  var used = getCount_(machine);
  if (op === 'consume' && used < DEMO_LIMIT) {
    used = used + 1;
    setCount_(machine, used);
  }
  if (used > DEMO_LIMIT) used = DEMO_LIMIT;

  var exp = Math.floor(Date.now() / 1000) + GRANT_TTL_SECS;
  var msg = ['grant-v1', machine, gen, nonce, op, used, DEMO_LIMIT, exp].join(':');
  var sigBytes = Utilities.computeRsaSha256Signature(msg, pem);
  var sig = Utilities.base64EncodeWebSafe(sigBytes);

  return jsonOut_({
    ok: true, machine: machine, gen: gen, nonce: nonce, op: op,
    used: used, limit: DEMO_LIMIT, exp: exp, sig: sig
  });
}

function getCount_(machine) {
  var sh = counterSheet_();
  var data = sh.getDataRange().getValues();
  for (var i = 1; i < data.length; i++) {
    if (String(data[i][0]) === machine) return parseInt(data[i][1], 10) || 0;
  }
  return 0;
}

function setCount_(machine, used) {
  var sh = counterSheet_();
  var data = sh.getDataRange().getValues();
  for (var i = 1; i < data.length; i++) {
    if (String(data[i][0]) === machine) {
      sh.getRange(i + 1, 2).setValue(used);
      sh.getRange(i + 1, 3).setValue(new Date());
      return;
    }
  }
  sh.appendRow([machine, used, new Date()]);
}

function counterSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('DemoCounters');
  if (!sh) { sh = ss.insertSheet('DemoCounters'); sh.appendRow(['Machine', 'Used', 'Updated']); }
  return sh;
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ---------- Telegram notifications (owner only) ---------- */
/**
 * Messages to the owner's Telegram when someone downloads or installs
 * Cabinet Designer. Two sources, neither of which touches the app:
 *
 *   - DOWNLOADS: checkDownloads() — a time trigger — reads the download
 *     counters of the installers on GitHub Releases and reports every
 *     increase. Anonymous by construction (GitHub gives a count, nothing
 *     else). The in-app update downloads the same Full installer, so a Full
 *     download is a new installation OR an update.
 *   - INSTALLATIONS / UPDATES: upsertClient_ above — the first time an
 *     installation id is seen, and when its version changes. Only for users
 *     who consented to statistics: without consent the app sends nothing.
 *
 * The messages carry the minimum: edition, version, country, plus the short
 * licence code — and its holder from the "Licenses" register — only when the
 * user ticked "link my statistics to my licence" (the payload carries the
 * code only then). Never the installation id or anything else from the
 * payload.
 * A failure to notify never fails the request that triggered it.
 *
 * SETUP (once):
 *   1. Telegram -> @BotFather -> /newbot -> copy the token.
 *   2. Send any message to your new bot.
 *   3. Project Settings -> Script properties -> add TELEGRAM_TOKEN = <token>
 *      (optional: GITHUB_TOKEN = a read-only token, avoids GitHub's limit of
 *      60 anonymous calls per hour shared by Google's servers).
 *   4. Run telegramSetup() from the editor: it stores your chat id, sends a
 *      test message and installs the 15-minute download check.
 *   5. Deploy -> Manage deployments -> edit the EXISTING one -> New version.
 */
var RELEASES_API = 'https://api.github.com/repos/Novermax/cabinet_designer/releases?per_page=30';

function telegramSetup() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('TELEGRAM_TOKEN');
  if (!token) throw new Error('Aggiungi prima la proprietà TELEGRAM_TOKEN');
  var res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/getUpdates',
                              { muteHttpExceptions: true });
  var updates = (JSON.parse(res.getContentText()).result) || [];
  var chat = '';
  for (var i = updates.length - 1; i >= 0 && !chat; i--) {
    var m = updates[i].message || updates[i].channel_post;
    if (m && m.chat) chat = String(m.chat.id);
  }
  if (!chat) throw new Error('Nessun messaggio trovato: scrivi qualcosa al bot e riprova');
  props.setProperty('TELEGRAM_CHAT_ID', chat);

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'checkDownloads') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkDownloads').timeBased().everyMinutes(15).create();
  // First run: records the current counts, says nothing. If GitHub refuses
  // it, no baseline exists and the first download after it would become the
  // baseline in silence — so say it now instead.
  var counted = checkDownloads();
  notifyTelegram_('✅ Cabinet Designer: notifiche attive (download ogni 15 minuti, ' +
                  'installazioni e aggiornamenti in tempo reale).' +
                  (counted ? '' : '\n⚠️ GitHub non ha risposto: aggiungi GITHUB_TOKEN ' +
                                  'nelle proprietà dello script e riesegui telegramSetup.'));
}

/** Trigger: report every increase of an installer's download counter. The
 *  first run (no stored counts) only records them. False when GitHub did not
 *  answer (nothing recorded). */
function checkDownloads() {
  var props = PropertiesService.getScriptProperties();
  var headers = { 'Accept': 'application/vnd.github+json' };
  var gh = props.getProperty('GITHUB_TOKEN');
  if (gh) headers['Authorization'] = 'Bearer ' + gh;
  var res = UrlFetchApp.fetch(RELEASES_API, { headers: headers, muteHttpExceptions: true });
  var code = res.getResponseCode();
  if (code !== 200) {
    // Try again at the next tick; the log says why (403/429 = GitHub's
    // anonymous limit, shared by Google's servers: add GITHUB_TOKEN; 401 =
    // the token expired). Said on Telegram ONCE per outage: a check that
    // fails in silence looks exactly like nobody downloading.
    console.log('GitHub ha risposto ' + code + ': ' + res.getContentText().slice(0, 300));
    if (!props.getProperty('DOWNLOAD_CHECK_FAILING')) {
      props.setProperty('DOWNLOAD_CHECK_FAILING', String(code));
      notifyTelegram_('⚠️ Controllo dei download fermo: GitHub risponde ' + code + '. ' +
                      (code === 401 ? 'Il GITHUB_TOKEN è scaduto: creane uno nuovo e ' +
                                      'sostituiscilo nelle proprietà dello script.'
                                    : gh ? 'Riprovo ogni 15 minuti.'
                                         : 'Aggiungi GITHUB_TOKEN nelle proprietà dello script.'));
    }
    return false;
  }
  if (props.getProperty('DOWNLOAD_CHECK_FAILING')) {
    props.deleteProperty('DOWNLOAD_CHECK_FAILING');
    notifyTelegram_('✅ Controllo dei download ripreso.');
  }
  var releases = JSON.parse(res.getContentText());

  var stored = props.getProperty('DOWNLOAD_COUNTS');
  var first = !stored;
  var prev = first ? {} : JSON.parse(stored);
  var now = {};
  var lines = [];
  releases.forEach(function (rel) {
    (rel.assets || []).forEach(function (a) {
      if (!/\.exe$/i.test(a.name)) return;
      now[a.id] = a.download_count;
      var delta = a.download_count - (prev[a.id] || 0);
      console.log(a.name + ': prima ' + (first ? '(primo giro)' : (prev[a.id] || 0)) +
                  ', ora ' + a.download_count);
      if (!first && delta > 0) {
        var what = /Demo/i.test(a.name) ? 'Demo'
                 : /Full/i.test(a.name) ? 'Full (nuova installazione o aggiornamento)'
                 : a.name;
        lines.push('⬇️ Download ' + what + ' — ' + a.name + ': +' + delta +
                   ' (totale ' + a.download_count + ')');
      }
    });
  });
  props.setProperty('DOWNLOAD_COUNTS', JSON.stringify(now));
  if (lines.length) notifyTelegram_(lines.join('\n'));
  return true;
}

function notifyTelegram_(text) {
  try {
    var props = PropertiesService.getScriptProperties();
    var token = props.getProperty('TELEGRAM_TOKEN');
    var chat = props.getProperty('TELEGRAM_CHAT_ID');
    if (!token || !chat) {
      console.log('Telegram non configurato (TELEGRAM_TOKEN / TELEGRAM_CHAT_ID): ' + text);
      return;
    }
    var res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'post',
      payload: { chat_id: chat, text: String(text).slice(0, 4000),
                 disable_web_page_preview: 'true' },
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) {
      console.log('Telegram ha risposto ' + res.getResponseCode() + ': ' +
                  res.getContentText().slice(0, 300));
    }
  } catch (err) {
    // A missed notification must never cost the statistics or the reply.
  }
}

/** " · licenza XXXXX-XXXXX (Holder)" for an installation that chose to link
 *  its statistics to its licence, "" otherwise. */
function licenseTag_(license) {
  return /^[0-9A-F]{5}-[0-9A-F]{5}$/.test(String(license || ''))
      ? ' · licenza ' + license + holderSuffix_(license) : '';
}

/**
 * Who holds a licence, from the owner's register of issued licences: the
 * private sheet "Licenses" (A = code "XXXXX-XXXXX", B = holder), filled by
 * hand from the licences the owner generates. Never stored in this file,
 * which is public. The register names whom the owner sold to; nothing here
 * is inferred from the statistics.
 */
var LICENSES_SHEET = 'Licenses';

/** " (Holder)" when the register knows the code, "" otherwise. */
function holderSuffix_(license) {
  try {
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(LICENSES_SHEET);
    if (!sh || sh.getLastRow() < 2) return '';
    var rows = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][0]).trim().toUpperCase() === license) {
        var holder = String(rows[i][1] || '').trim();
        return holder ? ' (' + holder + ')' : '';
      }
    }
  } catch (err) {
    // A missing name must never cost the notification.
  }
  return '';
}

function editionLabel_(edition) {
  return edition === 'full' ? 'Full' : edition === 'demo' ? 'Demo' : 'versione non dichiarata';
}

/** " · IT 🇮🇹" from an ISO country code, "" when unknown. */
function countryTag_(country) {
  if (!/^[A-Z]{2}$/.test(String(country || ''))) return '';
  var flag = String.fromCodePoint(0x1F1E6 + country.charCodeAt(0) - 65,
                                  0x1F1E6 + country.charCodeAt(1) - 65);
  return ' · ' + country + ' ' + flag;
}

/* ---------- helpers ---------- */

function appendRow_(sheetName, header, row) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(sheetName) || ss.insertSheet(sheetName);
  if (sh.getLastRow() === 0) sh.appendRow(header);
  sh.appendRow(row);
}

function getFolder_(name) {
  var it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}

function field_(label, val) { return label + ': ' + (val || '') + '\n'; }

function textOut_(s) { return ContentService.createTextOutput(s); }

/* ---------- News board + newsletter ---------- */
/**
 * ONE place to write, two ways out. Sheet "News", one row per news item:
 *
 *   A Date | B Title | C Text | D Image | E Publish | F Email | G Id | H Emailed
 *   | I Video
 *
 *   - Publish ticked -> on the public board https://cabinetdesigner.uk/news.html
 *     (served by doGet ?news=1; any edit of the sheet refreshes it).
 *   - Publish ticked, with the automatic sending on (Newsletter -> "Invio
 *     automatico: attiva / disattiva") -> also emailed to every confirmed
 *     subscriber, about 15 minutes after the last change to the row. Until
 *     then column H reads "In partenza alle HH:mm": untick Publish to stop
 *     it, or write "no" in H to publish without emailing. Each row is sent
 *     once: later corrections only change the website.
 *   - Email ticked -> by hand: sent when you choose Newsletter -> "Invia ora
 *     le novità spuntate" in the sheet's menu and answer Yes.
 *   - Gmail allows about 100 emails a day; what does not fit goes out by
 *     itself the next morning.
 *   - G and H are written by the script.
 *
 * Text (column C): a blank line starts a new paragraph, a line starting with
 * "- " is a bullet, **bold**, [text](https://link), and bare https:// links
 * become links. HTML is not interpreted (it is shown as written).
 * Image (column D): optional, an https:// link to a picture.
 * Video (column I): optional, a YouTube link (youtu.be/..., youtube.com/watch?v=...,
 * /shorts/...). On the board it plays in the page; in the email (no email
 * client plays video) it is the video's cover, linked to YouTube. Any other
 * https:// link becomes a "Watch the video" link.
 *
 * Subscribers (sheet "Subscribers"): double opt-in. The website form adds
 * the address as "pending" and emails a confirmation link; only "confirmed"
 * addresses receive the news. Every email carries an unsubscribe link, and
 * unsubscribing DELETES the row. Pending addresses never confirmed are
 * deleted after 30 days. Nothing else about a subscriber is stored.
 * Colleagues can be added by hand: paste their addresses in column A, under
 * the last row, and choose Newsletter -> "Aggiungi i colleghi incollati".
 * Their emails say that a colleague added them; whoever leaves is never added
 * again this way (only a short hash of the address is kept to know it).
 *
 * SETUP (once): paste this file, run newsSetup() from the editor (authorise
 * when asked), then Deploy -> Manage deployments -> edit the EXISTING one ->
 * New version. Reload the spreadsheet: the "Newsletter" menu appears.
 */
var WEBAPP_URL = 'https://script.google.com/macros/s/AKfycbwBr_eCBurBgWLB67oTVHHlJxTA_fxoWdV7x9fJ0n__UrcBAefE2VWuYGLpDDEfPhsu/exec';
var SITE_URL = 'https://cabinetdesigner.uk';
var NEWS_SHEET = 'News';
// Columns are only ever appended: rows already written keep their places.
var NEWS_HEADER = ['Date', 'Title', 'Text', 'Image', 'Publish', 'Email', 'Id', 'Emailed',
                   'Video'];
var SUBS_SHEET = 'Subscribers';
var SUBS_HEADER = ['Email', 'Status', 'Token', 'Subscribed', 'Confirmed', 'Received',
                   'Confirm sent', 'Source'];
var MAIL_RESERVE = 15;        // emails kept back each day for licences and contacts
var CONFIRMS_PER_DAY = 30;    // confirmation emails a day (a bot cannot eat the quota)
var PENDING_DAYS = 30;        // unconfirmed addresses are deleted after this
var NEWS_CACHE_KEY = 'news_json_v1';
var NEWS_CACHE_SECONDS = 600;
var COLLEAGUE = 'colleague';  // Source of the addresses added by hand
var ADDED_KEY = 'NL_ADDED';   // short hashes of every address ever added by hand
var AUTO_DELAY_MIN = 15;      // minutes without changes before a published row is emailed
var AUTO_SKIP_KEY = 'NL_AUTO_SKIP';   // ids already published when the automatic sending
                                      // was turned on; the property missing = off

/* -- the spreadsheet's menu ------------------------------------------------ */

function onOpen() {
  sheet_(NEWS_SHEET, NEWS_HEADER);   // a column added by a newer version gets its header
  SpreadsheetApp.getUi().createMenu('Newsletter')
    .addItem('Invia una prova a me (riga selezionata)', 'newsletterSendTest')
    .addItem('Invia ora le novità spuntate', 'newsletterSendNow')
    .addItem('Invio automatico: attiva / disattiva', 'newsletterAutoToggle')
    .addItem('Aggiungi i colleghi incollati (scheda Subscribers)', 'newsletterAddColleagues')
    .addSeparator()
    .addItem('Aggiorna subito la bacheca del sito', 'newsRefresh')
    .addItem('Stato iscritti e invii', 'newsletterStatus')
    .addToUi();
}

/** Simple trigger: an edit of the News sheet refreshes the public board. */
function onEdit(e) {
  if (e && e.range && e.range.getSheet().getName() === NEWS_SHEET) {
    CacheService.getScriptCache().remove(NEWS_CACHE_KEY);
  }
}

/** Run ONCE from the editor: sheets, checkboxes, an example row, the
 *  addresses that signed up with the old form, and the daily trigger. */
function newsSetup() {
  var news = sheet_(NEWS_SHEET, NEWS_HEADER);
  news.setFrozenRows(1);
  news.getRange(1, 1, 1, NEWS_HEADER.length).setFontWeight('bold');
  news.setColumnWidth(1, 100); news.setColumnWidth(2, 260);
  news.setColumnWidth(3, 520); news.setColumnWidth(4, 200);
  news.getRange('A2:A1000').setNumberFormat('yyyy-mm-dd');
  news.getRange('C2:C1000').setWrap(true).setVerticalAlignment('top');
  news.getRange('E2:F1000').insertCheckboxes();
  if (news.getLastRow() < 2 || !news.getRange(2, 2).getValue()) {
    news.getRange(2, 1, 1, 4).setValues([[new Date(),
      'Welcome to the Cabinet Designer news board',
      'This is where we post what is new in Cabinet Designer.\n\n' +
      '- new features and releases\n- tips for the workshop\n\n' +
      'Want them by email? **Subscribe** at the bottom of [the home page](' + SITE_URL + '/#newsletter).',
      '']]);
  }

  var subs = sheet_(SUBS_SHEET, SUBS_HEADER);
  subs.setFrozenRows(1);
  subs.getRange(1, 1, 1, SUBS_HEADER.length).setFontWeight('bold');

  // The old form posted signups to "Contacts". They asked for the updates,
  // so they come in as confirmed (source "old form"); delete a row to drop one.
  var imported = 0;
  var contacts = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Contacts');
  if (contacts && contacts.getLastRow() > 1) {
    contacts.getRange(2, 1, contacts.getLastRow() - 1, 4).getValues().forEach(function (r) {
      if (String(r[3]) !== 'Newsletter signup') return;
      var email = normalEmail_(r[2]);
      if (!email || findRow_(subs, 1, email)) return;
      var when = r[0] instanceof Date ? r[0] : new Date();
      subs.appendRow([cell_(email), 'confirmed', Utilities.getUuid(), when, when, ' ', '',
                      'old form']);
      imported++;
    });
  }

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'newsletterDaily') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('newsletterDaily').timeBased().everyDays(1).atHour(9).create();
  CacheService.getScriptCache().remove(NEWS_CACHE_KEY);
  console.log('Bacheca e newsletter pronte. Iscritti importati dal vecchio modulo: ' + imported);
}

/* -- the public board (doGet ?news=1) -------------------------------------- */

function newsOut_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get(NEWS_CACHE_KEY);
  if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);
  var items = newsRows_().filter(function (n) { return n.publish; }).map(function (n) {
    return { id: n.id, date: n.date, title: n.title, html: renderText_(n.text),
             image: n.image, video: n.video, youtube: n.youtube };
  });
  items.sort(function (a, b) {
    return a.date === b.date ? b.id - a.id : (a.date < b.date ? 1 : -1);
  });
  var json = JSON.stringify({ items: items });
  try { cache.put(NEWS_CACHE_KEY, json, NEWS_CACHE_SECONDS); } catch (err) { /* > 100 KB */ }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

function newsRefresh() {
  CacheService.getScriptCache().remove(NEWS_CACHE_KEY);
  SpreadsheetApp.getUi().alert('Bacheca aggiornata: il sito mostra già le righe con Publish spuntato.');
}

/**
 * The site release tool (packaging/rilascia_sito.py) puts the release on the
 * board. Owner only: Script Properties -> NEWS_POST_SECRET = <the string in
 * %LOCALAPPDATA%\CabinetDesigner\news_release_secret.txt>; without the
 * property every call is refused.
 *
 * One row per release, found by its title: publishing the same version again
 * rewrites Text, Image and Video and leaves everything else alone (Date,
 * Publish, Email, Id, Emailed). A new row is written in the first row without
 * a title, with Publish ticked and Email NOT ticked: the automatic sending
 * emails it if it is on, otherwise that stays the Newsletter menu's job.
 */
function handleNewsRelease_(p) {
  var secret = PropertiesService.getScriptProperties().getProperty('NEWS_POST_SECRET');
  if (!secret || String(p.secret || '') !== secret) return textOut_('ERROR: not authorised');
  var title = String(p.title || '').trim();
  if (!title) return textOut_('ERROR: no title');
  var sh = sheet_(NEWS_SHEET, NEWS_HEADER);
  var text = String(p.text || '');
  var image = safeUrl_(p.image) || '';
  var video = safeUrl_(p.video) || '';
  var last = sh.getLastRow();
  var titles = last >= 2 ? sh.getRange(2, 2, last - 1, 1).getValues() : [];
  var row = 0, free = 0;
  for (var i = 0; i < titles.length; i++) {
    var t = String(titles[i][0] || '').trim();
    if (t === title) { row = i + 2; break; }
    if (!t && !free) free = i + 2;
  }
  var verb = 'updated';
  if (row) {
    sh.getRange(row, 3, 1, 2).setValues([[text, image]]);
    sh.getRange(row, 9).setValue(video);
  } else {
    verb = 'added';
    row = free || last + 1;
    if (!free) sh.getRange(row, 5, 1, 2).insertCheckboxes();
    sh.getRange(row, 1, 1, 6).setValues([[new Date(), title, text, image, true, false]]);
    sh.getRange(row, 9).setValue(video);
  }
  newsRows_();   // gives the new row its Id
  CacheService.getScriptCache().remove(NEWS_CACHE_KEY);
  return textOut_('OK ' + verb + ' row ' + row);
}

/** Every row with a title, as an object; gives an Id to the rows that have
 *  none (the anchor news.html#n-<id> and the newsletter's bookkeeping). */
function newsRows_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(NEWS_SHEET);
  if (!sh || sh.getLastRow() < 2) return [];
  var values = sh.getRange(2, 1, sh.getLastRow() - 1, NEWS_HEADER.length).getValues();
  var maxId = 0;
  values.forEach(function (r) { maxId = Math.max(maxId, parseInt(r[6], 10) || 0); });
  var out = [];
  values.forEach(function (r, i) {
    var title = String(r[1] || '').trim();
    if (!title) return;
    var id = parseInt(r[6], 10) || 0;
    if (!id) {
      id = ++maxId;
      sh.getRange(i + 2, 7).setValue(id);
    }
    out.push({ row: i + 2, id: id, title: title, text: String(r[2] || ''),
               date: r[0] instanceof Date
                 ? Utilities.formatDate(r[0], Session.getScriptTimeZone(), 'yyyy-MM-dd') : '',
               image: safeUrl_(r[3]), publish: r[4] === true, email: r[5] === true,
               emailed: String(r[7] || ''), video: safeUrl_(r[8]),
               youtube: youtubeId_(r[8]) });
  });
  return out;
}

/* -- text -> HTML (one renderer for the board and the emails) ------------- */

function renderText_(text) {
  var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  var out = [], para = [], list = [];
  function flush() {
    if (para.length) out.push('<p>' + para.map(inline_).join('<br>') + '</p>');
    if (list.length) out.push('<ul>' + list.map(function (l) {
      return '<li>' + inline_(l) + '</li>'; }).join('') + '</ul>');
    para = []; list = [];
  }
  lines.forEach(function (line) {
    var bullet = /^\s*[-•*]\s+(.*)$/.exec(line);
    if (!line.trim()) { flush(); return; }
    if (bullet) { if (para.length) flush(); list.push(bullet[1]); return; }
    if (list.length) flush();
    para.push(line.trim());
  });
  flush();
  return out.join('\n');
}

function inline_(s) {
  s = esc_(s);
  s = s.replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g,
                '<a href="$2">$1</a>');
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]*[^\s<.,;:!?)])/g, '$1<a href="$2">$2</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return s;
}

function esc_(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** The 11-character id of a YouTube link, or "". */
function youtubeId_(u) {
  var m = /^https:\/\/(?:www\.|m\.)?(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/
            .exec(String(u || '').trim());
  return m ? m[1] : '';
}

function safeUrl_(u) {
  u = String(u || '').trim();
  return /^https:\/\/[^\s"'<>]+$/.test(u) ? u : '';
}

/* -- subscribing (doPost action=subscribe) --------------------------------- */

function normalEmail_(v) {
  var e = String(v || '').trim().toLowerCase();
  return e.length <= 254 && /^[^\s@<>"',;:()\[\]]+@[^\s@<>"',;:()\[\]]+\.[a-z]{2,}$/.test(e)
    ? e : '';
}

function handleSubscribe_(p) {
  if (p.website) return textOut_('OK');     // honeypot: only a bot fills the hidden field
  var email = normalEmail_(p.email);
  if (!email) return textOut_('ERROR: invalid email');
  var sh = sheet_(SUBS_SHEET, SUBS_HEADER);
  var row = findRow_(sh, 1, email);
  if (row) {
    var r = sh.getRange(row, 1, 1, SUBS_HEADER.length).getValues()[0];
    // Already confirmed: nothing to do, and nothing that tells a stranger so.
    if (r[1] !== 'confirmed') {
      var last = r[6] instanceof Date ? r[6].getTime() : 0;
      if (Date.now() - last > 10 * 60 * 1000) sendConfirm_(sh, row, email, r[2]);
    }
    return textOut_('OK');
  }
  var token = Utilities.getUuid();
  sh.appendRow([cell_(email), 'pending', token, new Date(), '', ' ', '', 'website']);
  sendConfirm_(sh, sh.getLastRow(), email, token);
  return textOut_('OK');
}

/** The confirmation email, unless today's share is used up (the daily
 *  trigger sends it then). */
function sendConfirm_(sh, row, email, token) {
  if (MailApp.getRemainingDailyQuota() <= MAIL_RESERVE || !takeConfirmSlot_()) return false;
  var link = WEBAPP_URL + '?nl=confirm&t=' + encodeURIComponent(token);
  var inner = '<h1 style="font-size:22px;margin:0 0 12px">Confirm your subscription</h1>' +
    '<p>Someone (hopefully you) asked to receive Cabinet Designer news at this address.</p>' +
    '<p style="margin:24px 0"><a href="' + link + '" style="background:#D4763A;color:#ffffff;' +
    'padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:bold">' +
    'Confirm subscription</a></p>' +
    '<p>If it was not you, ignore this email: without confirmation the address is ' +
    'deleted within ' + PENDING_DAYS + ' days.</p>';
  MailApp.sendEmail({
    to: email, name: 'Cabinet Designer', replyTo: NOTIFY_EMAIL,
    subject: 'Confirm your subscription to Cabinet Designer news',
    body: 'Someone (hopefully you) asked to receive Cabinet Designer news at this address.\n\n' +
          'Confirm here: ' + link + '\n\nIf it was not you, ignore this email: without ' +
          'confirmation the address is deleted within ' + PENDING_DAYS + ' days.',
    htmlBody: mailHtml_(inner, 'Cabinet Designer &middot; <a href="' + SITE_URL +
                        '" style="color:#7a6a5c">cabinetdesigner.uk</a>')
  });
  sh.getRange(row, 7).setValue(new Date());
  return true;
}

function takeConfirmSlot_() {
  var props = PropertiesService.getScriptProperties();
  var today = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
  var state = JSON.parse(props.getProperty('NL_CONFIRMS') || '{}');
  if (state.day !== today) state = { day: today, n: 0 };
  if (state.n >= CONFIRMS_PER_DAY) return false;
  state.n++;
  props.setProperty('NL_CONFIRMS', JSON.stringify(state));
  return true;
}

/* -- confirm / unsubscribe pages (doGet ?nl=...) ---------------------------- */
/* The link only opens a page; the change happens on its button. Mail
 * scanners open every link of an email, and a plain GET would confirm (or
 * unsubscribe) on their behalf. */

function newsletterPage_(kind, token) {
  token = String(token || '');
  var valid = /^[0-9a-f-]{36}$/i.test(token);
  var confirm = kind === 'confirm';
  var title = confirm ? 'Confirm your subscription' : 'Unsubscribe';
  var text = !valid ? 'This link is not valid.'
           : confirm ? 'One click and you will receive Cabinet Designer news by email.'
                     : 'One click and you will no longer receive Cabinet Designer news.';
  var button = !valid ? '' : '<button id="b">' + (confirm ? 'Confirm subscription'
                                                          : 'Unsubscribe') + '</button>';
  var html = '<!doctype html><html><head><base target="_top"><style>' +
    'body{margin:0;background:#1A1410;color:#F5EFE6;font-family:Arial,Helvetica,sans-serif}' +
    '.c{max-width:520px;margin:12vh auto;padding:32px;background:#2A221D;border-radius:12px}' +
    'h1{font-size:24px;margin:0 0 12px}p{color:#B8A99A;line-height:1.6}' +
    'button{background:#D4763A;color:#fff;border:0;border-radius:8px;padding:12px 22px;' +
    'font-size:16px;font-weight:bold;cursor:pointer}button:disabled{opacity:.6}' +
    'a{color:#D4763A}</style></head><body><div class="c"><h1>' + title + '</h1>' +
    '<p id="m">' + text + '</p>' + button +
    '<p style="margin-top:28px"><a href="' + SITE_URL + '/news.html">Read the news</a>' +
    ' &middot; <a href="' + SITE_URL + '">cabinetdesigner.uk</a></p></div>' +
    (valid ? '<script>var b=document.getElementById("b"),m=document.getElementById("m");' +
      'b.onclick=function(){b.disabled=true;google.script.run' +
      '.withSuccessHandler(function(t){m.textContent=t;b.style.display="none";})' +
      '.withFailureHandler(function(){m.textContent="Something went wrong, please try again.";' +
      'b.disabled=false;}).' + (confirm ? 'newsletterConfirm' : 'newsletterUnsubscribe') +
      '(' + JSON.stringify(token) + ');};</script>' : '') +
    '</body></html>';
  return HtmlService.createHtmlOutput(html).setTitle(title + ' — Cabinet Designer')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Called by the confirm page's button. */
function newsletterConfirm(token) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = sheet_(SUBS_SHEET, SUBS_HEADER);
    var row = /^[0-9a-f-]{36}$/i.test(String(token)) ? findRow_(sh, 3, String(token)) : 0;
    if (!row) return 'This link is no longer valid. Subscribe again from cabinetdesigner.uk.';
    if (sh.getRange(row, 2).getValue() === 'confirmed') return 'You are already subscribed. Thank you!';
    sh.getRange(row, 2).setValue('confirmed');
    sh.getRange(row, 5).setValue(new Date());
    notifyTelegram_('📰 Nuovo iscritto alla newsletter (confermati: ' + confirmedCount_(sh) + ')');
    return 'Subscription confirmed. Thank you! You will receive the next Cabinet Designer news.';
  } finally {
    lock.releaseLock();
  }
}

/** Called by the unsubscribe page's button: the row is deleted. */
function newsletterUnsubscribe(token) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = sheet_(SUBS_SHEET, SUBS_HEADER);
    var row = /^[0-9a-f-]{36}$/i.test(String(token)) ? findRow_(sh, 3, String(token)) : 0;
    if (!row) return 'This address is not subscribed (any more).';
    sh.deleteRow(row);
    notifyTelegram_('📭 Disiscrizione dalla newsletter (confermati: ' + confirmedCount_(sh) + ')');
    return 'You have been unsubscribed and your address has been deleted.';
  } finally {
    lock.releaseLock();
  }
}

function confirmedCount_(sh) {
  if (sh.getLastRow() < 2) return 0;
  return sh.getRange(2, 2, sh.getLastRow() - 1, 1).getValues()
           .filter(function (r) { return r[0] === 'confirmed'; }).length;
}

/* -- colleagues added by hand ----------------------------------------------- */

/** Menu: the addresses pasted in column A of Subscribers (rows with no Status;
 *  one per row, or many in a cell as copied from Outlook) become confirmed
 *  subscribers and, if asked, get the latest news already sent. Someone added
 *  before and no longer in the sheet has left: skipped and named. */
function newsletterAddColleagues() {
  var ui = SpreadsheetApp.getUi();
  var sh = sheet_(SUBS_SHEET, SUBS_HEADER);
  var pasted = pastedAddresses_(sh);
  if (pasted.bad.length) {
    ui.alert('Non ho aggiunto nessuno. Correggi prima questi indirizzi nella colonna A:\n\n' +
             pasted.bad.join('\n'));
    return;
  }
  if (!pasted.emails.length) {
    ui.alert('Incolla gli indirizzi nella colonna A della scheda Subscribers, sotto ' +
             'l\'ultima riga, lasciando vuote le altre colonne. Poi scegli di nuovo questa voce.');
    return;
  }
  var latest = newsRows_().filter(function (n) {
    return n.publish && /^Inviata/.test(n.emailed);
  }).sort(function (a, b) { return b.id - a.id; })[0];
  var ask = 'Aggiungere ' + pasted.emails.length + ' colleghi alla newsletter?\n\n' +
            pasted.emails.join('\n') + '\n\n';
  var answer = latest
    ? ui.alert('Aggiungi colleghi', ask + 'SÌ = aggiungi e manda subito anche l\'ultima novità ' +
               'già inviata, «' + latest.title + '»\nNO = aggiungi soltanto: riceveranno le ' +
               'prossime\nANNULLA = non fare niente', ui.ButtonSet.YES_NO_CANCEL)
    : ui.alert('Aggiungi colleghi', ask + 'Riceveranno le prossime novità.',
               ui.ButtonSet.OK_CANCEL);
  var send = !!latest && answer === ui.Button.YES;
  if (!send && answer !== ui.Button.NO && answer !== ui.Button.OK) return;

  var report;
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    report = addColleagues_(sh, pasted.emails, send ? latest : null);
  } finally {
    lock.releaseLock();
  }
  ui.alert('Aggiunti: ' + report.added.length +
    (send ? '\n«' + latest.title + '» inviata a: ' + report.sent : '') +
    (report.already.length ? '\n\nGià iscritti:\n' + report.already.join('\n') : '') +
    (report.gone.length ? '\n\nNon riaggiunti perché si sono disiscritti (possono iscriversi ' +
                          'da soli dal sito):\n' + report.gone.join('\n') : '') +
    (report.unsent.length ? '\n\nAggiunti, ma l\'ultima novità non è partita (limite ' +
       'giornaliero di Gmail o errore); riceveranno le prossime:\n' +
       report.unsent.join('\n') : ''));
}

/** The rows of column A without a Status: {rows, emails, bad}. */
function pastedAddresses_(sh) {
  var out = { rows: [], emails: [], bad: [] };
  if (sh.getLastRow() < 2) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r, i) {
    var text = String(r[0]).trim();
    if (!text || String(r[1]).trim()) return;
    out.rows.push(i + 2);
    // "Mario Rossi <mario@x.com>; ..." -> only the words with an @
    var words = text.split(/[\s,;<>"']+/).filter(function (w) { return w.indexOf('@') >= 0; });
    if (!words.length) out.bad.push(text);
    words.forEach(function (w) {
      var email = normalEmail_(w);
      if (!email) out.bad.push(w);
      else if (out.emails.indexOf(email) < 0) out.emails.push(email);
    });
  });
  return out;
}

function addColleagues_(sh, emails, issue) {
  var props = PropertiesService.getScriptProperties();
  var known = JSON.parse(props.getProperty(ADDED_KEY) || '[]');
  var report = { added: [], already: [], gone: [], unsent: [], sent: 0 };
  var raw = pastedAddresses_(sh).rows;   // read again: the sheet may have moved meanwhile
  var status = {};
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r, i) {
    if (String(r[1]).trim()) status[String(r[0]).trim().toLowerCase()] = { row: i + 2, is: r[1] };
  });
  var now = new Date();
  var fresh = [];
  emails.forEach(function (email) {
    var old = status[email];
    var hash = Utilities.base64Encode(Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256, email, Utilities.Charset.UTF_8)).slice(0, 12);
    if (old && old.is === 'confirmed') { report.already.push(email); return; }
    if (!old && known.indexOf(hash) >= 0) { report.gone.push(email); return; }
    if (known.indexOf(hash) < 0) known.push(hash);
    var token = Utilities.getUuid();
    if (old) {          // asked from the site and never confirmed
      sh.getRange(old.row, 2, 1, 2).setValues([['confirmed', token]]);
      sh.getRange(old.row, 5).setValue(now);
      sh.getRange(old.row, 8).setValue(COLLEAGUE);
    } else {
      sh.appendRow([cell_(email), 'confirmed', token, now, now, ' ', '', COLLEAGUE]);
    }
    report.added.push(email);
    fresh.push({ email: email, token: token });
  });
  props.setProperty(ADDED_KEY, JSON.stringify(known));
  for (var i = raw.length - 1; i >= 0; i--) sh.deleteRow(raw[i]);
  SpreadsheetApp.flush();

  if (issue) fresh.forEach(function (f) {
    if (MailApp.getRemainingDailyQuota() <= MAIL_RESERVE) { report.unsent.push(f.email); return; }
    try {
      sendIssue_(f.email, issue, SITE_URL + '/news.html#n-' + issue.id, '',
                 WEBAPP_URL + '?nl=unsubscribe&t=' + encodeURIComponent(f.token), COLLEAGUE);
      sh.getRange(findRow_(sh, 3, f.token), 6).setValue(receivedText_([issue.id]));
      report.sent++;
    } catch (err) {
      report.unsent.push(f.email);
    }
  });
  return report;
}

/* -- sending ---------------------------------------------------------------- */

function newsletterSendTest() {
  var ui = SpreadsheetApp.getUi();
  var sh = SpreadsheetApp.getActiveSheet();
  var row = sh.getActiveRange() ? sh.getActiveRange().getRow() : 0;
  if (sh.getName() !== NEWS_SHEET || row < 2) {
    ui.alert('Seleziona prima una riga della scheda News.');
    return;
  }
  var item = newsRows_().filter(function (n) { return n.row === row; })[0];
  if (!item) { ui.alert('La riga ' + row + ' non ha un titolo.'); return; }
  sendIssue_(NOTIFY_EMAIL, item, item.publish ? SITE_URL + '/news.html#n-' + item.id : '',
             '[PROVA] ', WEBAPP_URL + '?nl=unsubscribe&t=prova');
  ui.alert('Prova inviata a ' + NOTIFY_EMAIL + '.');
}

function newsletterSendNow() {
  var ui = SpreadsheetApp.getUi();
  var todo = newsRows_().filter(function (n) {
    return (n.email && !n.emailed) || /^In partenza/.test(n.emailed);
  });
  if (!todo.length) {
    ui.alert('Nessuna novità da inviare: spunta Email su una riga non ancora inviata ' +
             '(colonna Emailed vuota).');
    return;
  }
  var subs = sheet_(SUBS_SHEET, SUBS_HEADER);
  var n = confirmedCount_(subs);
  var quota = Math.max(0, MailApp.getRemainingDailyQuota() - MAIL_RESERVE);
  var titles = todo.map(function (t) { return '«' + t.title + '»'; }).join(', ');
  var answer = ui.alert('Invia newsletter',
    'Inviare ' + titles + ' a ' + n + ' iscritti confermati?\n\n' +
    'Oggi Gmail ne consente ancora ' + quota + ': il resto parte da solo nei giorni seguenti.',
    ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) return;
  var news = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(NEWS_SHEET);
  var props = PropertiesService.getScriptProperties();
  todo.forEach(function (t) { startIssue_(news, props, t); });
  var left = sendPending_();
  ui.alert(left ? 'Invio avviato: ne restano ' + left + ', partono da soli domattina.'
                : 'Newsletter inviata.');
}

/** Puts a row "In corso": sendPending_ does the sending. */
function startIssue_(news, props, issue) {
  props.setProperty('NL_START_' + issue.id, String(Date.now()));
  props.deleteProperty('NL_DUE_' + issue.id);
  news.getRange(issue.row, 8).setValue('In corso');
}

/* -- automatic sending ------------------------------------------------------ */

/** Menu: turns the automatic sending on or off. Turning it on never emails
 *  what is already on the board. */
function newsletterAutoToggle() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();
  var on = props.getProperty(AUTO_SKIP_KEY) !== null;
  var old = newsRows_().filter(function (n) { return n.publish && !n.emailed; });
  var answer = on
    ? ui.alert('Invio automatico: ATTIVO', 'Vuoi disattivarlo? Gli invii «In partenza» ' +
               'vengono annullati.', ui.ButtonSet.YES_NO)
    : ui.alert('Invio automatico: spento',
               'Vuoi attivarlo? Da ora ogni riga con Publish spuntato parte via email a tutti ' +
               'gli iscritti confermati, circa ' + AUTO_DELAY_MIN + ' minuti dopo l\'ultima ' +
               'modifica.' + (old.length ? '\n\nQueste righe già pubblicate NON verranno inviate: ' +
               old.map(function (n) { return '«' + n.title + '»'; }).join(', ') + '.' : ''),
               ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) return;

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'newsletterAuto') ScriptApp.deleteTrigger(t);
  });
  if (on) {
    props.deleteProperty(AUTO_SKIP_KEY);
    var news = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(NEWS_SHEET);
    newsRows_().forEach(function (n) {
      if (/^In partenza/.test(n.emailed)) unschedule_(news, props, n);
    });
    ui.alert('Invio automatico disattivato.');
    return;
  }
  props.setProperty(AUTO_SKIP_KEY, JSON.stringify(old.map(function (n) { return n.id; })));
  ScriptApp.newTrigger('newsletterAuto').timeBased().everyMinutes(5).create();
  ui.alert('Invio automatico attivato.');
}

/** Every 5 minutes: a row newly published is scheduled, a change to it moves
 *  the time forward, Publish unticked cancels it, and when its time comes it
 *  is sent. A timer and not onEdit, because the rows written by the release
 *  script never fire onEdit. */
function newsletterAuto() {
  var props = PropertiesService.getScriptProperties();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;   // busy: next time
  var start = false;
  try {
    var skip = props.getProperty(AUTO_SKIP_KEY);
    if (skip === null) return;
    skip = JSON.parse(skip);
    var news = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(NEWS_SHEET);
    var now = Date.now();
    newsRows_().forEach(function (n) {
      var scheduled = /^In partenza/.test(n.emailed);
      if (!n.publish) {
        if (scheduled) unschedule_(news, props, n);
        return;
      }
      if (skip.indexOf(n.id) >= 0 || (n.emailed && !scheduled) || !n.text.trim()) return;
      var sign = Utilities.base64Encode(Utilities.computeDigest(
        Utilities.DigestAlgorithm.MD5, [n.title, n.text, n.image, n.video].join('\n'),
        Utilities.Charset.UTF_8));
      var saved = JSON.parse(props.getProperty('NL_DUE_' + n.id) || '{}');
      if (!scheduled || saved.sign !== sign) {
        var due = now + AUTO_DELAY_MIN * 60 * 1000;
        var at = Utilities.formatDate(new Date(due), Session.getScriptTimeZone(), 'HH:mm');
        props.setProperty('NL_DUE_' + n.id, JSON.stringify({ due: due, sign: sign }));
        news.getRange(n.row, 8).setValue('In partenza alle ' + at);
        if (!scheduled) {
          notifyTelegram_('⏳ Newsletter «' + n.title + '» in partenza alle ' + at +
                          '. Per fermarla togli la spunta Publish.');
        }
      } else if (now >= saved.due) {
        startIssue_(news, props, n);
        start = true;
      }
    });
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  if (start) sendPending_();   // takes the lock itself
}

function unschedule_(news, props, issue) {
  props.deleteProperty('NL_DUE_' + issue.id);
  news.getRange(issue.row, 8).setValue('');
}

/** Sends what is "In corso" to every subscriber confirmed before it started
 *  and not served yet, within today's quota. Returns how many are left. */
function sendPending_() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var news = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(NEWS_SHEET);
    var issues = newsRows_().filter(function (n) { return /^In corso/.test(n.emailed); });
    if (!issues.length) return 0;
    var subs = sheet_(SUBS_SHEET, SUBS_HEADER);
    var props = PropertiesService.getScriptProperties();
    var started = Date.now();
    var left = 0;
    issues.sort(function (a, b) { return a.id - b.id; });
    issues.forEach(function (issue) {
      var since = parseInt(props.getProperty('NL_START_' + issue.id), 10) || Date.now();
      var link = issue.publish ? SITE_URL + '/news.html#n-' + issue.id : '';
      var rows = subs.getLastRow() < 2 ? [] :
        subs.getRange(2, 1, subs.getLastRow() - 1, SUBS_HEADER.length).getValues();
      var sent = 0, todo = 0;
      rows.forEach(function (r, i) {
        var confirmed = r[4] instanceof Date ? r[4].getTime() : 0;
        if (r[1] !== 'confirmed' || confirmed > since) return;
        var received = received_(r[5]);
        if (received.indexOf(issue.id) >= 0) return;
        todo++;
        if (MailApp.getRemainingDailyQuota() <= MAIL_RESERVE ||
            Date.now() - started > 5 * 60 * 1000) return;
        var unsub = WEBAPP_URL + '?nl=unsubscribe&t=' + encodeURIComponent(r[2]);
        sendIssue_(String(r[0]), issue, link, '', unsub, r[7]);
        subs.getRange(i + 2, 6).setValue(receivedText_(received.concat(issue.id)));
        sent++;
      });
      var remaining = todo - sent;
      if (remaining > 0) {
        news.getRange(issue.row, 8).setValue('In corso: ne restano ' + remaining);
        left += remaining;
      } else {
        news.getRange(issue.row, 8).setValue('Inviata ' + Utilities.formatDate(
          new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'));
        props.deleteProperty('NL_START_' + issue.id);
        notifyTelegram_('📰 Newsletter «' + issue.title + '» inviata.');
      }
    });
    return left;
  } finally {
    lock.releaseLock();
  }
}

/** Column Received, "#2 #6 #7", as the list of the news Ids. Without the "#"
 *  the sheet glued them into one number (2, 6 and 7 read 267): in the cells
 *  written that way every digit is an Id, there were fewer than ten. */
function received_(v) {
  v = String(v == null ? '' : v);
  return (v.match(v.indexOf('#') >= 0 ? /\d+/g : /\d/g) || []).map(Number);
}

function receivedText_(ids) {
  return ids.map(function (id) { return '#' + id; }).join(' ');
}

function sendIssue_(to, issue, link, prefix, unsubscribe, source) {
  var inner = '<h1 style="font-size:22px;margin:0 0 6px">' + esc_(issue.title) + '</h1>' +
    (issue.date ? '<div style="color:#7a6a5c;font-size:13px;margin-bottom:16px">' +
                  issue.date + '</div>' : '') +
    (issue.image ? '<img src="' + esc_(issue.image) + '" alt="" style="max-width:100%;' +
                   'border-radius:8px;margin-bottom:16px">' : '') +
    videoHtml_(issue) +
    renderText_(issue.text).replace(/<a /g, '<a style="color:#D4763A" ') +
    (link ? '<p style="margin-top:24px"><a href="' + link + '" style="color:#D4763A">' +
            'Read it on the website &rarr;</a></p>' : '');
  var why = source === COLLEAGUE
    ? 'You receive this email because a colleague who develops Cabinet Designer added your ' +
      'address to the news of '
    : 'You receive this email because you subscribed to Cabinet Designer news on ';
  var footer = why +
    '<a href="' + SITE_URL + '" style="color:#7a6a5c">cabinetdesigner.uk</a>.' +
    (unsubscribe ? ' <a href="' + unsubscribe + '" style="color:#7a6a5c">Unsubscribe</a>' : '');
  MailApp.sendEmail({
    to: to, name: 'Cabinet Designer', replyTo: NOTIFY_EMAIL,
    subject: (prefix || '') + issue.title,
    body: issue.title + '\n\n' + issue.text +
          (issue.video ? '\n\nWatch the video: ' + issue.video : '') + (link ? '\n\nRead it on the website: ' + link : '') +
          (source === COLLEAGUE ? '\n\n' + why + 'cabinetdesigner.uk.' : '') +
          (unsubscribe ? '\n\nUnsubscribe: ' + unsubscribe : ''),
    htmlBody: mailHtml_(inner, footer)
  });
}

/** The video in an email: no client plays it, so the cover (YouTube's
 *  own thumbnail) with a "play" bar under it, both linked to the video. */
function videoHtml_(issue) {
  if (!issue.video) return '';
  var href = esc_(issue.video);
  var bar = '<a href="' + href + '" style="display:block;background:#1A1410;color:#F5EFE6;' +
    'text-decoration:none;font-weight:bold;padding:10px 14px;border-radius:0 0 8px 8px">' +
    '&#9654;&nbsp; Watch the video</a>';
  if (!issue.youtube) return '<p style="margin:0 0 16px">' + bar + '</p>';
  return '<div style="margin:0 0 16px"><a href="' + href + '" style="display:block">' +
    '<img src="https://img.youtube.com/vi/' + issue.youtube + '/hqdefault.jpg" ' +
    'alt="Watch the video" style="display:block;width:100%;max-width:552px;' +
    'border-radius:8px 8px 0 0"></a>' + bar + '</div>';
}

function mailHtml_(inner, footer) {
  return '<!doctype html><html><body style="margin:0;background:#F5EFE6;' +
    'font-family:Arial,Helvetica,sans-serif;color:#1A1410">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>' +
    '<td align="center" style="padding:24px 12px">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" ' +
    'style="max-width:600px;background:#ffffff;border-radius:10px">' +
    '<tr><td style="background:#1A1410;color:#F5EFE6;padding:18px 24px;' +
    'border-radius:10px 10px 0 0;font-size:18px;font-weight:bold">Cabinet Designer</td></tr>' +
    '<tr><td style="padding:24px;font-size:15px;line-height:1.6">' + inner + '</td></tr>' +
    '<tr><td style="padding:16px 24px;font-size:12px;color:#7a6a5c;border-top:1px solid #eee">' +
    footer + '</td></tr></table></td></tr></table></body></html>';
}

/** Daily trigger: continues the sends that did not fit, sends the
 *  confirmations held back, deletes the addresses never confirmed. */
function newsletterDaily() {
  sendPending_();
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SUBS_SHEET);
  if (!sh || sh.getLastRow() < 2) return;
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, SUBS_HEADER.length).getValues();
  var limit = Date.now() - PENDING_DAYS * 24 * 3600 * 1000;
  for (var i = rows.length - 1; i >= 0; i--) {
    var r = rows[i];
    if (r[1] !== 'pending') continue;   // confirmed, or pasted and not added yet
    var since = r[3] instanceof Date ? r[3].getTime() : 0;
    if (since < limit) { sh.deleteRow(i + 2); continue; }
    if (!(r[6] instanceof Date)) sendConfirm_(sh, i + 2, String(r[0]), String(r[2]));
  }
}

function newsletterStatus() {
  var subs = sheet_(SUBS_SHEET, SUBS_HEADER);
  var confirmed = confirmedCount_(subs);
  var pending = Math.max(0, subs.getLastRow() - 1) - confirmed;
  var sending = newsRows_().filter(function (n) {
    return /^In (corso|partenza)/.test(n.emailed);
  });
  var auto = PropertiesService.getScriptProperties().getProperty(AUTO_SKIP_KEY) !== null;
  SpreadsheetApp.getUi().alert('Invio automatico: ' + (auto ? 'attivo' : 'spento') +
    '\nIscritti confermati: ' + confirmed +
    '\nIn attesa di conferma: ' + pending +
    '\nEmail ancora disponibili oggi: ' + MailApp.getRemainingDailyQuota() +
    ' (' + MAIL_RESERVE + ' tenute per licenze e contatti)' +
    (sending.length ? '\nInvii in corso: ' + sending.map(function (n) {
      return '«' + n.title + '» (' + n.emailed + ')'; }).join(', ') : ''));
}
