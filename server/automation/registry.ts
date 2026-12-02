import { bumrungradService } from './services/bumrungrad';
import { facebookService } from './services/facebook';
import { instagramService } from './services/instagram';
import { openaiService } from './services/openai';
import { topgolfService } from './services/topgolf';
import { twilioService } from './services/twilio';
import type { AutomationService } from './types';

export const SERVICES: Record<string, AutomationService> = {
  twilio: twilioService,
  openai: openaiService,
  bumrungrad: bumrungradService,
  topgolf: topgolfService,
  facebook: facebookService,
  instagram: instagramService,
};
