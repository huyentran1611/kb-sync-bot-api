import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../../common/admin.guard.js';
import { ChatRateLimitGuard } from './chat-rate-limit.guard.js';
import { SendMessageDto } from './chat.dto.js';
import { ChatService, type ChatReply, type ConversationSummary } from './chat.service.js';

@Controller('chat')
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Post('messages')
  @UseGuards(ChatRateLimitGuard)
  @HttpCode(200)
  send(@Body() dto: SendMessageDto): Promise<ChatReply> {
    return this.chat.sendMessage(dto.conversationId, dto.message);
  }

  /** Admin only: lists every visitor's conversation. A single conversation is reached by its random id, which only its owner knows. */
  @Get('conversations')
  @UseGuards(AdminGuard)
  list(): Promise<ConversationSummary[]> {
    return this.chat.listConversations();
  }

  @Get('conversations/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.chat.getConversation(id);
  }
}
