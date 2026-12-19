import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Article } from '../articles/article.entity.js';
import { VectorStoreModule } from '../vector-store/vector-store.module.js';
import { ChatController } from './chat.controller.js';
import { ChatMessage } from './chat-message.entity.js';
import { ChatService } from './chat.service.js';
import { Conversation } from './conversation.entity.js';
import { AiService } from './ai.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([Conversation, ChatMessage, Article]), VectorStoreModule],
  controllers: [ChatController],
  providers: [ChatService, AiService],
})
export class ChatModule {}
