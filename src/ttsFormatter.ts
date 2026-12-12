import { Dictionary } from './dictionary';
import { getEmojiName } from './emojiNames';

const MAX_BODY_LENGTH = 150;

// コードブロック: ```lang?\n...\n``` （閉じていない場合も末尾まで含む）
const CODE_BLOCK_RE = /```[^\n]*\n[\s\S]*?(?:```|$)/g;

// インラインコード: `...`
const INLINE_CODE_RE = /`([^`]+)`/g;

// 複数行引用: >>> 以降全て
const MULTI_LINE_QUOTE_RE = /^>>>[ \t]?[\s\S]*$/m;

// 単一行引用: > で始まる連続行
const SINGLE_LINE_QUOTE_RE = /(?:^>[ \t]?.*$\n?)+/gm;

// スポイラー: ||text||（中身が空の |||| はスポイラーにならない）
const SPOILER_RE = /\|\|[\s\S]+?\|\|/;
const SPOILER_LABEL = 'ネタバレ防止';

// Discord カスタム絵文字: <:name:id> または <a:name:id>
const CUSTOM_EMOJI_RE = /<a?:\w+:\d+>/g;

// Unicode 絵文字（国旗 / Emoji_Presentation / VS16 付きテキスト絵文字 + 肌色修飾子・キーキャップ・タグ列 + ZWJ シーケンス）
// 国旗の地域指示子は単体でも Emoji_Presentation なので、2文字の組を先に試して1つの絵文字として扱う
const EMOJI_COMPONENT_RE = '(?:\\p{Emoji_Presentation}|\\p{Emoji}\\uFE0F)(?:[\\u{1F3FB}-\\u{1F3FF}]|\\u20E3|[\\u{E0020}-\\u{E007E}]+\\u{E007F})?';
const UNICODE_EMOJI_SRC = `\\p{Regional_Indicator}{2}|${EMOJI_COMPONENT_RE}(?:\\u200D${EMOJI_COMPONENT_RE})*`;
const UNICODE_EMOJI_RE = new RegExp(UNICODE_EMOJI_SRC, 'gu');

// カスタム絵文字と Unicode 絵文字を1つずつ取り出す
const EMOJI_TOKEN_RE = new RegExp(`${CUSTOM_EMOJI_RE.source}|${UNICODE_EMOJI_SRC}`, 'gu');
// カスタム絵文字や名前の分からない絵文字の読み（定型文なので辞書は適用しない）
const EMOJI_LABEL = '絵文字';

// メンション: <@id>, <@!id>, <@&id>, <#id>
const MENTION_RE = /<@[!&]?\d+>|<#\d+>/g;

// URL（RFC 3986 準拠、IDN 非対応）
// unreserved / reserved / pct-encoded で構成される文字のみマッチ
// eslint-disable-next-line no-useless-escape
const URL_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+/g;
// URL 末尾で文脈上の句読点として使われやすい文字を除去
const URL_TRAILING_RE = /[.),;:!?']+$/;

// 改行および連続する空白
const WHITESPACE_RE = /[\n\r]+|\s{2,}/g;

// 読み上げをスキップする記法: 半角・全角のスラッシュ2つで始まる
const SKIP_PREFIX_RE = /^[/／]{2}/;

export function shouldSkipMessage (text: string): boolean {
  return SKIP_PREFIX_RE.test(text.trim());
}

export interface TtsUser {
  nickname: string | null;
  displayName: string;
}

function sanitize (text: string): string {
  return text
    .replace(CUSTOM_EMOJI_RE, '')
    .replace(UNICODE_EMOJI_RE, '')
    .replace(MENTION_RE, '')
    .replace(URL_RE, '')
    .replace(WHITESPACE_RE, ' ')
    .trim();
}

function resolveName (user: TtsUser, dict?: Dictionary): string {
  if (user.nickname !== null) {
    let cleaned = sanitize(user.nickname);
    if (dict) cleaned = dict.apply(cleaned);
    if (cleaned.length > 0) {
      return cleaned;
    }
  }
  let cleaned = sanitize(user.displayName);
  if (dict) cleaned = dict.apply(cleaned);
  return cleaned;
}

export interface AttachmentCounts {
  image: number;
  video: number;
  // スポイラー添付を含むか（画像・動画以外の添付も対象）
  spoiler?: boolean;
}

function formatAttachmentLabel (counts: AttachmentCounts): string {
  const mixed = counts.image > 0 && counts.video > 0;
  const parts: string[] = [];
  if (counts.image > 0) {
    parts.push((!mixed && counts.image === 1) ? '画像' : `画像${counts.image}枚`);
  }
  if (counts.video > 0) {
    parts.push((!mixed && counts.video === 1) ? '動画' : `動画${counts.video}本`);
  }
  return parts.join('・');
}

function readUnicodeEmojiName (emoji: string, dict?: Dictionary): string {
  const name = getEmojiName(emoji);
  if (name === undefined) {
    return EMOJI_LABEL;
  }
  return dict ? dict.apply(name) : name;
}

// 絵文字（と空白）だけで構成される本文なら、絵文字の名前を「、」でつないだ読みを返す。そうでなければ空文字。
// 連打された同じ絵文字で同じ言葉を繰り返さないよう、連続して同じ読みになるものは1つにまとめる
function readEmojiOnlyText (text: string, dict?: Dictionary): string {
  const tokens = text.match(EMOJI_TOKEN_RE) ?? [];
  if (tokens.length === 0 || text.replace(EMOJI_TOKEN_RE, '').trim() !== '') {
    return '';
  }
  const names: string[] = [];
  for (const token of tokens) {
    const name = token.startsWith('<') ? EMOJI_LABEL : readUnicodeEmojiName(token, dict);
    if (names[names.length - 1] !== name) {
      names.push(name);
    }
  }
  return names.join('、');
}

// リプライ先の呼びかけ。名前が解決できない場合は付けない
function formatReplyPrefix (replyTo: TtsUser, dict?: Dictionary): string {
  const name = resolveName(replyTo, dict);
  return name.length > 0 ? `${name}へのリプライ、` : '';
}

export function formatTtsMessage (text: string, user: TtsUser, dict?: Dictionary, attachments?: AttachmentCounts, skipName?: boolean, replyTo?: TtsUser): string {
  let body = text;

  // コードブロックを「コード省略」に置換
  body = body.replace(CODE_BLOCK_RE, 'コード省略');

  // スポイラーの判定はコードブロックを除去した後に行う（コードブロック内では無効なため）
  const hasSpoiler = SPOILER_RE.test(body);

  // インラインコードのバッククォートを除去（中身はそのまま）
  body = body.replace(INLINE_CODE_RE, '$1');

  // 複数行引用（>>>）を「引用省略」に置換
  body = body.replace(MULTI_LINE_QUOTE_RE, '引用省略');

  // 単一行引用（>）を「引用省略」に置換
  body = body.replace(SINGLE_LINE_QUOTE_RE, '引用省略\n');

  // 絵文字のみの投稿かどうかは、絵文字を削除する前の本文で判定する
  const emojiSource = body;

  // カスタム絵文字の削除
  body = body.replace(CUSTOM_EMOJI_RE, '');

  // Unicode 絵文字の削除
  body = body.replace(UNICODE_EMOJI_RE, '');

  // メンションの削除
  body = body.replace(MENTION_RE, '');

  // URL の置換（末尾の句読点・括弧を保持）
  body = body.replace(URL_RE, (match) => {
    const trailing = match.match(URL_TRAILING_RE);
    return trailing ? 'URL' + trailing[0] : 'URL';
  });

  // 空白の正規化
  body = body.replace(WHITESPACE_RE, ' ').trim();

  // 辞書置換
  if (dict) body = dict.apply(body);

  // スポイラーを含む場合は本文全体を伏せる（一部だけ読んでも前後の文脈からネタバレしうるため）。
  // 定型文なので辞書は適用しない
  if (hasSpoiler || attachments?.spoiler) {
    body = SPOILER_LABEL;
  }

  // 処理後に本文が空の場合は添付を読み上げる。添付もなく絵文字だけの投稿なら絵文字の名前を読み上げる
  // （「🚽」だけで離席を伝えるなど、絵文字だけの投稿にも意味があるため）
  if (body.length === 0) {
    const label = attachments ? formatAttachmentLabel(attachments) : '';
    body = label.length > 0 ? label : readEmojiOnlyText(emojiSource, dict);
    if (body.length === 0) {
      return '';
    }
  }

  // 文字数制限
  if (body.length > MAX_BODY_LENGTH) {
    body = body.slice(0, MAX_BODY_LENGTH) + '以下略';
  }

  const replyPrefix = replyTo ? formatReplyPrefix(replyTo, dict) : '';

  if (skipName) {
    return replyPrefix + body;
  }
  const name = resolveName(user, dict);
  if (name.length === 0) {
    return replyPrefix + body;
  }
  return `${name}、${replyPrefix}${body}`;
}

const MAX_REPLY_LENGTH = 500;

export function formatUrlSummary (summary: string): string {
  const body = `要約：${summary}`;
  if (body.length > MAX_BODY_LENGTH) {
    return body.slice(0, MAX_BODY_LENGTH) + '以下略';
  }
  return body;
}

export function formatUrlSummaryReply (summary: string): string {
  const body = `要約：${summary}`;
  if (body.length > MAX_REPLY_LENGTH) {
    return body.slice(0, MAX_REPLY_LENGTH);
  }
  return body;
}

export function formatImageSummary (summary: string): string {
  const body = `概要：${summary}`;
  if (body.length > MAX_BODY_LENGTH) {
    return body.slice(0, MAX_BODY_LENGTH) + '以下略';
  }
  return body;
}

export function formatImageSummaryReply (summary: string): string {
  const body = `概要：${summary}`;
  if (body.length > MAX_REPLY_LENGTH) {
    return body.slice(0, MAX_REPLY_LENGTH);
  }
  return body;
}

export function resolveMentions (text: string, users: Map<string, TtsUser>, roles: Map<string, string>): string {
  let result = text;
  for (const [id, user] of users) {
    const name = resolveName(user);
    const pattern = new RegExp(`<@!?${id}>`, 'g');
    result = result.replace(pattern, name.length > 0 ? `@${name}` : '');
  }
  for (const [id, roleName] of roles) {
    const pattern = new RegExp(`<@&${id}>`, 'g');
    result = result.replace(pattern, `@${roleName}`);
  }
  return result.replace(/\s{2,}/g, ' ').trim();
}

export type StateMessageType = 'join' | 'leave' | 'streamStart' | 'streamEnd' | 'cameraOn' | 'cameraOff';

const STATE_SUFFIXES: Record<StateMessageType, { default: string; zundamon: string }> = {
  join: { default: '参加しました', zundamon: '参加したのだ' },
  leave: { default: '退出しました', zundamon: '退出したのだ' },
  streamStart: { default: 'ライブ配信を開始しました', zundamon: 'ライブ配信を開始したのだ' },
  streamEnd: { default: 'ライブ配信を終了しました', zundamon: 'ライブ配信を終了したのだ' },
  cameraOn: { default: 'カメラをつけました', zundamon: 'カメラをつけたのだ' },
  cameraOff: { default: 'カメラを切りました', zundamon: 'カメラを切ったのだ' }
};

export function formatStateMessage (type: StateMessageType, user: TtsUser, model?: string, dict?: Dictionary): string {
  const suffixes = STATE_SUFFIXES[type];
  const suffix = model === 'zundamon' ? suffixes.zundamon : suffixes.default;
  return `${resolveName(user, dict)}が${suffix}`;
}
