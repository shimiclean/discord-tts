import { ChannelType } from 'discord.js';
import { buildJoinCommand, executeJoinCommand, JoinCommandDeps } from './joinCommand';

describe('joinCommand', () => {
  describe('buildJoinCommand', () => {
    it('コマンド名がjoinである', () => {
      expect(buildJoinCommand().name).toBe('join');
    });

    it('説明文が設定されている', () => {
      expect(buildJoinCommand().description).toBeTruthy();
    });
  });

  describe('executeJoinCommand', () => {
    const human = { user: { bot: false } };
    const bot = { user: { bot: true } };

    function createInteraction (options: { channelType?: ChannelType; members?: object[] } = {}) {
      const members = options.members ?? [human];
      return {
        guildId: 'guild1',
        channel: {
          type: options.channelType ?? ChannelType.GuildVoice,
          id: 'channel1',
          members: new Map(members.map((m, i) => [`member${i}`, m]))
        },
        reply: jest.fn().mockResolvedValue(undefined)
      };
    }

    function createDeps (connectedChannelId?: string): JoinCommandDeps & { [K in keyof JoinCommandDeps]: jest.Mock } {
      return {
        isAllowed: jest.fn().mockReturnValue(true),
        getConnectedChannelId: jest.fn().mockReturnValue(connectedChannelId),
        leave: jest.fn(),
        join: jest.fn()
      };
    }

    it('未参加ならボイスチャンネルに参加し、全員に見える形で知らせる', async () => {
      const interaction = createInteraction();
      const deps = createDeps();

      await executeJoinCommand(interaction as any, deps);

      expect(deps.join).toHaveBeenCalledWith(interaction.channel);
      expect(deps.leave).not.toHaveBeenCalled();
      expect(interaction.reply).toHaveBeenCalledWith({ content: 'ボイスチャンネルに参加しました' });
    });

    it('同じチャンネルに参加中なら、接続を破棄してから参加し直す', async () => {
      const interaction = createInteraction();
      const deps = createDeps('channel1');
      const order: string[] = [];
      deps.leave.mockImplementation(() => order.push('leave'));
      deps.join.mockImplementation(() => order.push('join'));

      await executeJoinCommand(interaction as any, deps);

      expect(deps.leave).toHaveBeenCalledWith('guild1');
      expect(order).toEqual(['leave', 'join']);
      expect(interaction.reply).toHaveBeenCalledWith({ content: 'ボイスチャンネルに接続し直しました' });
    });

    it('別のチャンネルで読み上げ中なら参加せず、エフェメラルで知らせる', async () => {
      const interaction = createInteraction();
      const deps = createDeps('channel2');

      await executeJoinCommand(interaction as any, deps);

      expect(deps.leave).not.toHaveBeenCalled();
      expect(deps.join).not.toHaveBeenCalled();
      expect(interaction.reply).toHaveBeenCalledWith({ content: '別のボイスチャンネルで読み上げ中のため参加できません', ephemeral: true });
    });

    it('ボイスチャンネルに誰もいなければ参加せず、エフェメラルで知らせる', async () => {
      const interaction = createInteraction({ members: [] });
      const deps = createDeps();

      await executeJoinCommand(interaction as any, deps);

      expect(deps.join).not.toHaveBeenCalled();
      expect(interaction.reply).toHaveBeenCalledWith({ content: 'ボイスチャンネルに誰もいないため参加しません', ephemeral: true });
    });

    it('Bot しかいない場合も誰もいないとみなす', async () => {
      const interaction = createInteraction({ members: [bot, bot] });
      const deps = createDeps('channel1');

      await executeJoinCommand(interaction as any, deps);

      expect(deps.leave).not.toHaveBeenCalled();
      expect(deps.join).not.toHaveBeenCalled();
      expect(interaction.reply).toHaveBeenCalledWith({ content: 'ボイスチャンネルに誰もいないため参加しません', ephemeral: true });
    });

    it('Bot と人がいる場合は参加する', async () => {
      const interaction = createInteraction({ members: [bot, human] });
      const deps = createDeps();

      await executeJoinCommand(interaction as any, deps);

      expect(deps.join).toHaveBeenCalled();
    });

    it('読み上げ対象外のチャンネルでは参加せず、エフェメラルで知らせる', async () => {
      const interaction = createInteraction();
      const deps = createDeps();
      deps.isAllowed.mockReturnValue(false);

      await executeJoinCommand(interaction as any, deps);

      expect(deps.isAllowed).toHaveBeenCalledWith('guild1', 'channel1');
      expect(deps.join).not.toHaveBeenCalled();
      expect(interaction.reply).toHaveBeenCalledWith({ content: 'このボイスチャンネルは読み上げの対象外です', ephemeral: true });
    });

    it('ボイスチャンネル以外で実行された場合はエフェメラルでエラーを返す', async () => {
      const interaction = createInteraction({ channelType: ChannelType.GuildText });
      const deps = createDeps();

      await executeJoinCommand(interaction as any, deps);

      expect(deps.join).not.toHaveBeenCalled();
      expect(interaction.reply).toHaveBeenCalledWith({ content: 'ボイスチャンネルのチャットでのみ使用できます', ephemeral: true });
    });

    it('参加に失敗した場合はエラーログを出してエフェメラルで知らせ、例外を投げない', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const interaction = createInteraction();
      const deps = createDeps();
      const error = new Error('ギルドが見つかりません');
      deps.join.mockImplementation(() => { throw error; });

      await expect(executeJoinCommand(interaction as any, deps)).resolves.toBeUndefined();

      expect(errorSpy).toHaveBeenCalledWith('/join 参加エラー (guild1):', error);
      expect(interaction.reply).toHaveBeenCalledWith({ content: 'ボイスチャンネルへの参加に失敗しました', ephemeral: true });
      errorSpy.mockRestore();
    });
  });
});
