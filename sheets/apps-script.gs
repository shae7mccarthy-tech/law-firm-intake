/**
 * Google Apps Script: receives enquiries from the triage app and adds them to a sheet.
 *
 * Setup:
 * 1. Create a Google Sheet. Extensions > Apps Script. Paste this file in.
 * 2. Change SECRET below to a long random string. Put the same value in SHEET_SECRET in your .env / Vercel.
 * 3. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 * 4. Copy the web app URL into SHEET_WEBHOOK_URL.
 */

const SECRET = 'change-me-to-a-long-random-string';

const HEADERS = [
  'Received', 'Name', 'Email', 'Phone', 'Practice area', 'Urgency', 'Headline',
  'Other parties', 'Key dates', 'Risk flags', 'Next step', 'Original enquiry', 'Status',
  'Booking', 'Agent note',
];

function doPost(e) {
  const data = JSON.parse(e.postData.contents);
  if (data.secret !== SECRET) {
    return json({ ok: false, error: 'unauthorised' });
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Enquiries') || ss.insertSheet('Enquiries');
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }

  sheet.appendRow([
    new Date(data.received_at), data.name, data.email, data.phone, data.practice_area,
    data.urgency, data.headline, data.other_parties, data.key_dates, data.risk_flags,
    data.next_step, data.enquiry, data.status || 'New',
    data.booking || '', data.agent_note || '',
  ]);

  // Highlight urgent rows so they stand out in the sheet.
  if (data.urgency === 'urgent' || data.urgency === 'emergency') {
    sheet.getRange(sheet.getLastRow(), 1, 1, HEADERS.length).setBackground('#fdecea');
  }

  return json({ ok: true });
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
