// SYNTHETIC / 模拟：全部字段和消息正文均为测试构造，未取自 QQ。
export const MOCK_ALLOWED_GROUP = '10001';
export const MOCK_OTHER_GROUP = '10002';

export function mockGroupEvent(overrides: Record<string, unknown> = {}) {
  return {
    post_type: 'message',
    message_type: 'group',
    group_id: 10001,
    message_id: 42,
    time: 1_700_000_000,
    sender: { nickname: 'MOCK_SENDER_DO_NOT_STORE' },
    user_id: 90001,
    message: [
      { type: 'reply', data: { id: '41' } },
      { type: 'text', data: { text: '[MOCK] 推理基准示例' } },
      { type: 'at', data: { qq: '90002' } },
      { type: 'image', data: { url: 'https://example.invalid/mock-image' } },
      { type: 'json', data: { data: JSON.stringify({ meta: { news: { jumpUrl: 'https://example.invalid/mock-paper' } } }) } },
    ],
    ...overrides,
  };
}
