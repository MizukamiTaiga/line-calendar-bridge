// ============================================================
// LINEカレンダー受信箱（Google Apps Script）
// 役割: LINE公式アカウントへのメッセージを受け取り、
//       このスプレッドシートの「inbox」シートに記録し、
//       LINEに受付の自動返信をする。
//       かがみんは doGet の読み取り口から定期的に読みに来る。
//
// スクリプトプロパティ（プロジェクトの設定 → スクリプト プロパティ）:
//   CHANNEL_ACCESS_TOKEN : LINEのチャネルアクセストークン（長期）
//   READ_API_KEY         : かがみん側の読み取り用キー（手順書の値）
// ============================================================

var SHEET_NAME = 'inbox';
var ACK_TEXT = '受け付けたよ。カレンダーに登録しておくね。';

function getSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.appendRow(['received_at', 'user_id', 'text', 'message_id']);
  }
  return sheet;
}

function doPost(e) {
  try {
    var body = JSON.parse(e.postData.contents);
    var events = body.events || [];
    var props = PropertiesService.getScriptProperties();
    var token = props.getProperty('CHANNEL_ACCESS_TOKEN');
    var sheet = getSheet_();
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev.type === 'message' && ev.message && ev.message.type === 'text') {
        sheet.appendRow([
          new Date(),
          (ev.source && ev.source.userId) || '',
          ev.message.text,
          String(ev.message.id)
        ]);
        if (ev.replyToken && token) {
          reply_(token, ev.replyToken, ACK_TEXT);
        }
      }
    }
  } catch (err) {
    // Webhookの検証リクエスト等で落ちても、必ず200を返す
    console.error(err);
  }
  return ContentService.createTextOutput('OK');
}

function reply_(token, replyToken, text) {
  UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({
      replyToken: replyToken,
      messages: [{ type: 'text', text: text }]
    }),
    muteHttpExceptions: true
  });
}

function doGet(e) {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('READ_API_KEY');
  if (!key || !e.parameter || e.parameter.key !== key) {
    return ContentService
      .createTextOutput(JSON.stringify({ error: 'unauthorized' }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  var sheet = getSheet_();
  var values = sheet.getDataRange().getValues();
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    rows.push({
      received_at: values[i][0] instanceof Date
        ? values[i][0].toISOString()
        : String(values[i][0]),
      user_id: String(values[i][1]),
      text: String(values[i][2]),
      message_id: String(values[i][3])
    });
  }
  return ContentService
    .createTextOutput(JSON.stringify({ rows: rows }))
    .setMimeType(ContentService.MimeType.JSON);
}
