import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';

export class SendMessageDto {
  /** null/omitted starts a new conversation. */
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsUUID()
  conversationId?: string | null;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  message: string;
}
