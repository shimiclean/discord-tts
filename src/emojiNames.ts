import emojiData from 'emojibase-data/ja/compact.json';

// VS16（異体字セレクタ）。同じ絵文字でも付く・付かないが送信元によって揺れるため、照合時は取り除く
const VS16_RE = /️/g;

function normalize (emoji: string): string {
  return emoji.replace(VS16_RE, '');
}

// 絵文字 → Unicode CLDR の日本語名。肌色違いは修飾子を除いた元の絵文字の名前に寄せる
// （「サムズアップ: 薄い肌色」のように肌色まで読むのは冗長なため）
const EMOJI_NAMES = new Map<string, string>();
for (const emoji of emojiData) {
  EMOJI_NAMES.set(normalize(emoji.unicode), emoji.label);
  for (const skin of emoji.skins ?? []) {
    EMOJI_NAMES.set(normalize(skin.unicode), emoji.label);
  }
}

// 1つの絵文字（ZWJ シーケンス・国旗を含む）の日本語名を返す。見つからなければ undefined
export function getEmojiName (emoji: string): string | undefined {
  return EMOJI_NAMES.get(normalize(emoji));
}
