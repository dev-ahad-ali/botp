import { autodeskService } from './services/autodesk';
import { bumrungradService } from './services/bumrungrad';
import { facebookService } from './services/facebook';
import { agodaService } from './services/agoda';
import { stripeService } from './services/stripe';
import { instagramService } from './services/instagram';
import { openaiService } from './services/openai';
import { twilioService } from './services/twilio';
import type { AutomationService } from './types';

export const SERVICES: Record<string, AutomationService> = {
  twilio: twilioService,
  openai: openaiService,
  bumrungrad: bumrungradService,
  facebook: facebookService,
  instagram: instagramService,
  agoda: agodaService,
  stripe: stripeService,
  autodesk: autodeskService,
};
