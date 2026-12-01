import { bumrungradService } from './services/bumrungrad';
import { openaiService } from './services/openai';
import { tradeupService } from './services/tradeup';
import { twilioService } from './services/twilio';
import type { AutomationService } from './types';

export const SERVICES: Record<string, AutomationService> = {
  twilio: twilioService,
  openai: openaiService,
  bumrungrad: bumrungradService,
  tradeup: tradeupService,
};
