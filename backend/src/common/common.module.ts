import { Module } from '@nestjs/common';
import { RequestLoggingMiddleware } from './middleware/request-logging.middleware';
import { RequestContextService } from './request-context.service';

@Module({
  providers: [RequestLoggingMiddleware, RequestContextService],
  exports: [RequestLoggingMiddleware, RequestContextService],
})
export class CommonModule {}
