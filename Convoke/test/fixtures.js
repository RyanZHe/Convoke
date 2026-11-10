import { seededData as emptyData } from '../src/core.js';
export function seededData() {
  const data = emptyData();
  data.conversations = [
    { id: 'test-room', type: 'chat', title: 'Test room' },
    { id: 'test-chat', type: 'chat', title: 'Chat' },
  ];
  data.messages = [{ id: 'welcome', conversationId: 'test-room', senderId: 'system', kind: 'info', body: 'Test welcome' }];
  return data;
}
