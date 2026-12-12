import { getEmojiName } from './emojiNames';

describe('getEmojiName', () => {
  it('Unicode 絵文字の日本語名（CLDR）を返す', () => {
    expect(getEmojiName('🚽')).toBe('便器');
    expect(getEmojiName('😂')).toBe('嬉し泣き');
  });

  it('肌色修飾子付きの絵文字は修飾子を除いた元の絵文字の名前を返す', () => {
    expect(getEmojiName('👍🏻')).toBe('サムズアップ');
    expect(getEmojiName('👍🏿')).toBe('サムズアップ');
  });

  it('肌色修飾子付きの ZWJ シーケンスも元の絵文字の名前を返す', () => {
    expect(getEmojiName('👨🏻‍💻')).toBe('男性技術者');
  });

  it('ZWJ シーケンスは全体で1つの絵文字として名前を返す', () => {
    expect(getEmojiName('👨‍👩‍👧')).toBe('家族: 男性 女性 女の子');
  });

  it('国旗は地域指示子2文字の組で名前を返す', () => {
    expect(getEmojiName('🇯🇵')).toBe('旗: 日本');
  });

  it('タグシーケンスの旗の名前を返す', () => {
    expect(getEmojiName('🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}')).toBe('旗: イングランド');
  });

  it('キーキャップ絵文字の名前を返す', () => {
    expect(getEmojiName('1️⃣')).toBe('囲み数字: 1');
  });

  it('VS16（\\uFE0F）の有無に関係なく同じ名前を返す', () => {
    expect(getEmojiName('❤️')).toBe('赤いハート');
    expect(getEmojiName('❤')).toBe('赤いハート');
    expect(getEmojiName('❤️‍🔥')).toBe('燃えるハート');
    expect(getEmojiName('❤‍🔥')).toBe('燃えるハート');
  });

  it('データに無い組み合わせは undefined を返す', () => {
    // 地域指示子の組だが、対応する国・地域がない
    expect(getEmojiName('🇦🇦')).toBeUndefined();
  });

  it('絵文字でない文字列や空文字は undefined を返す', () => {
    expect(getEmojiName('あ')).toBeUndefined();
    expect(getEmojiName('')).toBeUndefined();
  });

  it('複数の絵文字を連結した文字列は undefined を返す（1絵文字ずつ引く前提）', () => {
    expect(getEmojiName('🚽🏃')).toBeUndefined();
  });
});
