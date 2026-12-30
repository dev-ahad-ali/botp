export type WaitStepDef = {
  key: string;
  label: string;
  /** Default seconds when browser environment/proxy mode is enabled for the service. */
  envSec: number;
  /** Default seconds when browser environment/proxy mode is disabled for the service. */
  noEnvSec: number;
};

export type ServiceWaitDef = {
  service: string;
  label: string;
  steps: WaitStepDef[];
};

const S = (key: string, label: string, envSec: number, noEnvSec = envSec): WaitStepDef => ({ key, label, envSec, noEnvSec });

export const SERVICE_WAIT_DEFS: ServiceWaitDef[] = [
  {
    service: '__engine',
    label: 'General (all services)',
    steps: [
      S('after_browser_reset', 'After browser reset before continuing', 1.5, 1.5),
      S('service_switch', 'After switching service tab / captcha load', 60, 60),
    ],
  },
  {
    service: 'agoda',
    label: 'Agoda',
    steps: [
      S('page_settle', 'Page/form settle (before submit)', 25, 10),
      S('before_name_fill', 'Before filling name (form 2)', 2, 2),
      S('after_name_fill', 'After filling name fields', 1, 1),
      S('name_submit_settle', 'After name fill before continue', 10, 2),
      S('otp_submit_settle', 'After OTP fill before continue', 10, 2),
      S('after_otp_to_profile', 'After OTP submit before profile', 3, 3),
      S('before_link_click', 'Before clicking Link phone number', 3, 3),
      S('phone_modal_load', 'Wait for phone modal to load', 15, 15),
      S('country_list_open', 'After opening country list', 0.5, 0.5),
      S('after_country_select', 'After selecting country', 0.3, 0.3),
      S('before_phone_submit', 'Before submitting phone modal', 0.8, 0.8),
      S('after_phone_submit', 'After submitting phone modal', 3, 3),
      S('after_modal_close', 'After closing phone modal', 0.5, 0.5),
    ],
  },
  {
    service: 'twilio',
    label: 'Twilio',
    steps: [
      S('page_settle', 'Page/form settle (before submit)', 25, 10),
      S('action_pause', 'Small pause between actions', 0.4, 0.4),
      S('signup_captcha_wait', 'Signup CAPTCHA wait before submit', 5, 5),
      S('before_number_submit', 'Before each phone number submit', 5, 5),
      S('number_retry_wait', 'After phone submit / retry settle', 2, 2),
      S('login_captcha_wait', 'Login password CAPTCHA wait', 5, 5),
    ],
  },
  {
    service: 'instagram',
    label: 'Instagram',
    steps: [
      S('page_settle', 'Page/form settle (before submit)', 25, 10),
      S('action_pause', 'Small pause between actions', 25, 10),
      S('step_wait', 'Step wait (form ready / next page settle)', 5, 5),
      S('retry_wait', 'Wait before retrying with new number', 5, 5),
    ],
  },
  {
    service: 'openai',
    label: 'OpenAI',
    steps: [
      S('page_settle', 'Page/form settle (before submit)', 25, 10),
      S('action_pause', 'Small pause between actions', 25, 10),
      S('form1_settle', 'Form 1 settle wait', 5, 5),
      S('code_form_wait', 'Wait after code form reached', 2.5, 2.5),
    ],
  },
  {
    service: 'bumrungrad',
    label: 'Bumrungrad',
    steps: [
      S('page_settle', 'Page/form settle (before submit)', 25, 10),
      S('action_pause', 'Small pause between actions', 25, 10),
      S('validation_wait', 'Validation settle after phone fill', 0.8, 0.8),
      S('after_submit_wait', 'Wait after submit before returning to start', 8, 8),
    ],
  },
  {
    service: 'facebook',
    label: 'Facebook',
    steps: [
      S('page_settle', 'Page/form settle (before submit)', 25, 10),
      S('action_pause', 'Small pause between actions', 25, 10),
      S('step_wait', 'Step wait (form ready / next page settle)', 5, 5),
    ],
  },
  {
    service: 'stripe',
    label: 'Stripe',
    steps: [
      S('register_settle', 'Register form settle before fill', 25, 10),
      S('before_register_submit', 'Before create account submit', 1, 1),
      S('before_verify_email_wait', 'Before waiting for Stripe verify email', 1, 1),
      S('before_open_verify_link', 'Before opening verify-email link', 1, 1),
      S('after_verify_link_load', 'After verify-email page loads', 2, 2),
      S('after_email_verified_click', 'After Done/Go to dashboard click', 2, 2),
      S('business_settle', 'Business form settle before fill', 2, 2),
      S('before_business_continue', 'Before business Continue click', 1, 1),
      S('before_open_settings', 'Before opening Stripe settings URL', 1, 1),
      S('settings_settle', 'Settings page settle', 2, 2),
      S('personal_settle', 'Personal details page settle', 2, 2),
      S('after_add_contact_click', 'After Add contact phone number click', 2, 2),
      S('before_phone_code_fill', 'Before entering phone verification code', 1, 1),
      S('after_phone_code_submit', 'After phone verification code auto-submit', 2, 2),
      S('before_phone_fill', 'Before filling phone number', 1, 1),
      S('before_phone_submit', 'Before phone number submit', 1, 1),
      S('after_phone_submit', 'After phone number submit', 1, 1),
      S('after_phone_submit_wait', 'Wait after phone submit before Back/next number', 3, 3),
      S('before_next_phone_round', 'Before next phone-number round', 1, 1),
    ],
  },
  {
    service: 'autodesk',
    label: 'Autodesk',
    steps: [
      S('action_pause', 'Small pause between actions', 0.3, 0.3),
      S('after_form1_submit', 'Wait after Complete to submit before Form 2', 2, 2),
      S('after_send_code_click', 'Wait after Send security code click', 2, 2),
      S('resend_delay', 'Delay between Resend code clicks', 1, 1),
      S('after_resend', 'Wait after Resend code before clicking Back', 1, 1),
      S('after_back', 'Wait after clicking Back before next round', 1, 1),
    ],
  },
];

export function waitSettingKey(service: string, step: string, mode: 'env' | 'noenv') {
  return `wait_${service}_${step}_${mode}`;
}

export function getWaitDefaultSec(service: string, step: string, mode: 'env' | 'noenv'): number | undefined {
  const svc = SERVICE_WAIT_DEFS.find((s) => s.service === service);
  const def = svc?.steps.find((s) => s.key === step);
  if (!def) return undefined;
  return mode === 'env' ? def.envSec : def.noEnvSec;
}

export function getWaitSec(
  cfg: Record<string, string | undefined>,
  service: string,
  step: string,
  mode: 'env' | 'noenv',
): number {
  const key = waitSettingKey(service, step, mode);
  const raw = cfg[key];
  if (raw !== undefined && raw.trim() !== '') {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return getWaitDefaultSec(service, step, mode) ?? 0;
}

export function getWaitMs(
  cfg: Record<string, string | undefined>,
  service: string,
  step: string,
  proxyEnabled: boolean,
): number {
  return Math.round(getWaitSec(cfg, service, step, proxyEnabled ? 'env' : 'noenv') * 1000);
}
