import { bumrungradService } from './services/bumrungrad';
import { openaiService } from './services/openai';
import { twilioService } from './services/twilio';
import type { AutomationService } from './types';

export const SERVICES: Record<string, AutomationService> = {
  twilio: twilioService,
  openai: openaiService,
  bumrungrad: bumrungradService,
};
