export type CountryProfile = {
  iso2: string;
  name: string;
  timezone: string;
  locale: string;
  latitude: number;
  longitude: number;
};

export type CountryLookup = {
  country?: string;
  countryCode?: string;
  dialCode?: string;
  phone?: string;
};

type Row = [iso2: string, name: string, timezone: string, locale: string, latitude: number, longitude: number, dial: string];

// One sensible default per country. Multi-timezone countries use a common/default
// zone rather than trying to guess a city from the phone number.
const ROWS: Row[] = [
  ['US', 'United States', 'America/New_York', 'en-US', 38.9, -77.04, '1'],
  ['CA', 'Canada', 'America/Toronto', 'en-CA', 43.65, -79.38, '1'],
  ['RU', 'Russia', 'Europe/Moscow', 'ru-RU', 55.76, 37.62, '7'],
  ['KZ', 'Kazakhstan', 'Asia/Almaty', 'kk-KZ', 43.24, 76.89, '7'],
  ['EG', 'Egypt', 'Africa/Cairo', 'ar-EG', 30.04, 31.24, '20'],
  ['ZA', 'South Africa', 'Africa/Johannesburg', 'en-ZA', -26.2, 28.05, '27'],
  ['GR', 'Greece', 'Europe/Athens', 'el-GR', 37.98, 23.73, '30'],
  ['NL', 'Netherlands', 'Europe/Amsterdam', 'nl-NL', 52.37, 4.9, '31'],
  ['BE', 'Belgium', 'Europe/Brussels', 'nl-BE', 50.85, 4.35, '32'],
  ['FR', 'France', 'Europe/Paris', 'fr-FR', 48.86, 2.35, '33'],
  ['ES', 'Spain', 'Europe/Madrid', 'es-ES', 40.42, -3.7, '34'],
  ['HU', 'Hungary', 'Europe/Budapest', 'hu-HU', 47.5, 19.04, '36'],
  ['IT', 'Italy', 'Europe/Rome', 'it-IT', 41.9, 12.5, '39'],
  ['RO', 'Romania', 'Europe/Bucharest', 'ro-RO', 44.43, 26.1, '40'],
  ['CH', 'Switzerland', 'Europe/Zurich', 'de-CH', 47.38, 8.54, '41'],
  ['AT', 'Austria', 'Europe/Vienna', 'de-AT', 48.21, 16.37, '43'],
  ['GB', 'United Kingdom', 'Europe/London', 'en-GB', 51.51, -0.13, '44'],
  ['DK', 'Denmark', 'Europe/Copenhagen', 'da-DK', 55.68, 12.57, '45'],
  ['SE', 'Sweden', 'Europe/Stockholm', 'sv-SE', 59.33, 18.07, '46'],
  ['NO', 'Norway', 'Europe/Oslo', 'nb-NO', 59.91, 10.75, '47'],
  ['PL', 'Poland', 'Europe/Warsaw', 'pl-PL', 52.23, 21.01, '48'],
  ['DE', 'Germany', 'Europe/Berlin', 'de-DE', 52.52, 13.4, '49'],
  ['PE', 'Peru', 'America/Lima', 'es-PE', -12.05, -77.04, '51'],
  ['MX', 'Mexico', 'America/Mexico_City', 'es-MX', 19.43, -99.13, '52'],
  ['CU', 'Cuba', 'America/Havana', 'es-CU', 23.11, -82.37, '53'],
  ['AR', 'Argentina', 'America/Argentina/Buenos_Aires', 'es-AR', -34.6, -58.38, '54'],
  ['BR', 'Brazil', 'America/Sao_Paulo', 'pt-BR', -23.55, -46.63, '55'],
  ['CL', 'Chile', 'America/Santiago', 'es-CL', -33.45, -70.67, '56'],
  ['CO', 'Colombia', 'America/Bogota', 'es-CO', 4.71, -74.07, '57'],
  ['VE', 'Venezuela', 'America/Caracas', 'es-VE', 10.48, -66.9, '58'],
  ['MY', 'Malaysia', 'Asia/Kuala_Lumpur', 'ms-MY', 3.14, 101.69, '60'],
  ['AU', 'Australia', 'Australia/Sydney', 'en-AU', -33.87, 151.21, '61'],
  ['ID', 'Indonesia', 'Asia/Jakarta', 'id-ID', -6.21, 106.85, '62'],
  ['PH', 'Philippines', 'Asia/Manila', 'fil-PH', 14.6, 120.98, '63'],
  ['NZ', 'New Zealand', 'Pacific/Auckland', 'en-NZ', -36.85, 174.76, '64'],
  ['SG', 'Singapore', 'Asia/Singapore', 'en-SG', 1.35, 103.82, '65'],
  ['TH', 'Thailand', 'Asia/Bangkok', 'th-TH', 13.76, 100.5, '66'],
  ['JP', 'Japan', 'Asia/Tokyo', 'ja-JP', 35.68, 139.69, '81'],
  ['KR', 'South Korea', 'Asia/Seoul', 'ko-KR', 37.57, 126.98, '82'],
  ['VN', 'Vietnam', 'Asia/Ho_Chi_Minh', 'vi-VN', 10.82, 106.63, '84'],
  ['CN', 'China', 'Asia/Shanghai', 'zh-CN', 39.9, 116.41, '86'],
  ['TR', 'Turkey', 'Europe/Istanbul', 'tr-TR', 41.01, 28.98, '90'],
  ['IN', 'India', 'Asia/Kolkata', 'en-IN', 28.61, 77.21, '91'],
  ['PK', 'Pakistan', 'Asia/Karachi', 'ur-PK', 33.68, 73.05, '92'],
  ['AF', 'Afghanistan', 'Asia/Kabul', 'fa-AF', 34.53, 69.17, '93'],
  ['LK', 'Sri Lanka', 'Asia/Colombo', 'si-LK', 6.93, 79.86, '94'],
  ['MM', 'Myanmar', 'Asia/Yangon', 'my-MM', 16.87, 96.2, '95'],
  ['IR', 'Iran', 'Asia/Tehran', 'fa-IR', 35.69, 51.39, '98'],
  ['SS', 'South Sudan', 'Africa/Juba', 'en-SS', 4.85, 31.6, '211'],
  ['MA', 'Morocco', 'Africa/Casablanca', 'ar-MA', 31.79, -7.09, '212'],
  ['DZ', 'Algeria', 'Africa/Algiers', 'ar-DZ', 36.75, 3.06, '213'],
  ['TN', 'Tunisia', 'Africa/Tunis', 'ar-TN', 36.81, 10.18, '216'],
  ['LY', 'Libya', 'Africa/Tripoli', 'ar-LY', 32.89, 13.19, '218'],
  ['GM', 'Gambia', 'Africa/Banjul', 'en-GM', 13.45, -16.58, '220'],
  ['SN', 'Senegal', 'Africa/Dakar', 'fr-SN', 14.72, -17.47, '221'],
  ['MR', 'Mauritania', 'Africa/Nouakchott', 'ar-MR', 18.08, -15.98, '222'],
  ['ML', 'Mali', 'Africa/Bamako', 'fr-ML', 12.65, -8.0, '223'],
  ['GN', 'Guinea', 'Africa/Conakry', 'fr-GN', 9.51, -13.71, '224'],
  ['CI', "Côte d'Ivoire", 'Africa/Abidjan', 'fr-CI', 5.36, -4.01, '225'],
  ['BF', 'Burkina Faso', 'Africa/Ouagadougou', 'fr-BF', 12.37, -1.53, '226'],
  ['NE', 'Niger', 'Africa/Niamey', 'fr-NE', 13.51, 2.11, '227'],
  ['TG', 'Togo', 'Africa/Lome', 'fr-TG', 6.13, 1.22, '228'],
  ['BJ', 'Benin', 'Africa/Porto-Novo', 'fr-BJ', 6.5, 2.6, '229'],
  ['MU', 'Mauritius', 'Indian/Mauritius', 'en-MU', -20.16, 57.5, '230'],
  ['LR', 'Liberia', 'Africa/Monrovia', 'en-LR', 6.3, -10.8, '231'],
  ['SL', 'Sierra Leone', 'Africa/Freetown', 'en-SL', 8.48, -13.23, '232'],
  ['GH', 'Ghana', 'Africa/Accra', 'en-GH', 5.6, -0.19, '233'],
  ['NG', 'Nigeria', 'Africa/Lagos', 'en-NG', 6.52, 3.38, '234'],
  ['TD', 'Chad', 'Africa/Ndjamena', 'fr-TD', 12.11, 15.05, '235'],
  ['CF', 'Central African Republic', 'Africa/Bangui', 'fr-CF', 4.37, 18.56, '236'],
  ['CM', 'Cameroon', 'Africa/Douala', 'fr-CM', 4.05, 9.7, '237'],
  ['CV', 'Cape Verde', 'Atlantic/Cape_Verde', 'pt-CV', 14.93, -23.51, '238'],
  ['ST', 'São Tomé and Príncipe', 'Africa/Sao_Tome', 'pt-ST', 0.34, 6.73, '239'],
  ['GQ', 'Equatorial Guinea', 'Africa/Malabo', 'es-GQ', 1.65, 10.31, '240'],
  ['GA', 'Gabon', 'Africa/Libreville', 'fr-GA', 0.39, 9.45, '241'],
  ['CG', 'Republic of the Congo', 'Africa/Brazzaville', 'fr-CG', -4.27, 15.28, '242'],
  ['CD', 'DR Congo', 'Africa/Kinshasa', 'fr-CD', -4.44, 15.27, '243'],
  ['AO', 'Angola', 'Africa/Luanda', 'pt-AO', -8.84, 13.23, '244'],
  ['GW', 'Guinea-Bissau', 'Africa/Bissau', 'pt-GW', 11.86, -15.6, '245'],
  ['SC', 'Seychelles', 'Indian/Mahe', 'en-SC', -4.62, 55.45, '248'],
  ['SD', 'Sudan', 'Africa/Khartoum', 'ar-SD', 15.5, 32.56, '249'],
  ['RW', 'Rwanda', 'Africa/Kigali', 'rw-RW', -1.94, 30.06, '250'],
  ['ET', 'Ethiopia', 'Africa/Addis_Ababa', 'am-ET', 9.01, 38.76, '251'],
  ['SO', 'Somalia', 'Africa/Mogadishu', 'so-SO', 2.04, 45.34, '252'],
  ['DJ', 'Djibouti', 'Africa/Djibouti', 'fr-DJ', 11.59, 43.15, '253'],
  ['KE', 'Kenya', 'Africa/Nairobi', 'en-KE', -1.29, 36.82, '254'],
  ['TZ', 'Tanzania', 'Africa/Dar_es_Salaam', 'sw-TZ', -6.82, 39.28, '255'],
  ['UG', 'Uganda', 'Africa/Kampala', 'en-UG', 0.35, 32.58, '256'],
  ['BI', 'Burundi', 'Africa/Bujumbura', 'fr-BI', -3.38, 29.36, '257'],
  ['MZ', 'Mozambique', 'Africa/Maputo', 'pt-MZ', -25.97, 32.57, '258'],
  ['ZM', 'Zambia', 'Africa/Lusaka', 'en-ZM', -15.39, 28.32, '260'],
  ['MG', 'Madagascar', 'Indian/Antananarivo', 'mg-MG', -18.88, 47.51, '261'],
  ['RE', 'Réunion', 'Indian/Reunion', 'fr-RE', -20.88, 55.45, '262'],
  ['ZW', 'Zimbabwe', 'Africa/Harare', 'en-ZW', -17.83, 31.05, '263'],
  ['NA', 'Namibia', 'Africa/Windhoek', 'en-NA', -22.56, 17.08, '264'],
  ['MW', 'Malawi', 'Africa/Blantyre', 'en-MW', -15.79, 35.01, '265'],
  ['LS', 'Lesotho', 'Africa/Maseru', 'en-LS', -29.31, 27.48, '266'],
  ['BW', 'Botswana', 'Africa/Gaborone', 'en-BW', -24.65, 25.91, '267'],
  ['SZ', 'Eswatini', 'Africa/Mbabane', 'en-SZ', -26.32, 31.14, '268'],
  ['KM', 'Comoros', 'Indian/Comoro', 'ar-KM', -11.7, 43.25, '269'],
  ['SH', 'Saint Helena', 'Atlantic/St_Helena', 'en-SH', -15.96, -5.71, '290'],
  ['ER', 'Eritrea', 'Africa/Asmara', 'ti-ER', 15.33, 38.93, '291'],
  ['AW', 'Aruba', 'America/Aruba', 'nl-AW', 12.52, -70.03, '297'],
  ['FO', 'Faroe Islands', 'Atlantic/Faroe', 'fo-FO', 62.01, -6.77, '298'],
  ['GL', 'Greenland', 'America/Nuuk', 'kl-GL', 64.18, -51.72, '299'],
  ['GI', 'Gibraltar', 'Europe/Gibraltar', 'en-GI', 36.14, -5.35, '350'],
  ['PT', 'Portugal', 'Europe/Lisbon', 'pt-PT', 38.72, -9.14, '351'],
  ['LU', 'Luxembourg', 'Europe/Luxembourg', 'lb-LU', 49.61, 6.13, '352'],
  ['IE', 'Ireland', 'Europe/Dublin', 'en-IE', 53.35, -6.26, '353'],
  ['IS', 'Iceland', 'Atlantic/Reykjavik', 'is-IS', 64.15, -21.94, '354'],
  ['AL', 'Albania', 'Europe/Tirane', 'sq-AL', 41.33, 19.82, '355'],
  ['MT', 'Malta', 'Europe/Malta', 'mt-MT', 35.9, 14.51, '356'],
  ['CY', 'Cyprus', 'Asia/Nicosia', 'el-CY', 35.17, 33.37, '357'],
  ['FI', 'Finland', 'Europe/Helsinki', 'fi-FI', 60.17, 24.94, '358'],
  ['BG', 'Bulgaria', 'Europe/Sofia', 'bg-BG', 42.7, 23.32, '359'],
  ['LT', 'Lithuania', 'Europe/Vilnius', 'lt-LT', 54.69, 25.28, '370'],
  ['LV', 'Latvia', 'Europe/Riga', 'lv-LV', 56.95, 24.11, '371'],
  ['EE', 'Estonia', 'Europe/Tallinn', 'et-EE', 59.44, 24.75, '372'],
  ['MD', 'Moldova', 'Europe/Chisinau', 'ro-MD', 47.01, 28.86, '373'],
  ['AM', 'Armenia', 'Asia/Yerevan', 'hy-AM', 40.18, 44.51, '374'],
  ['BY', 'Belarus', 'Europe/Minsk', 'be-BY', 53.9, 27.57, '375'],
  ['AD', 'Andorra', 'Europe/Andorra', 'ca-AD', 42.51, 1.52, '376'],
  ['MC', 'Monaco', 'Europe/Monaco', 'fr-MC', 43.74, 7.42, '377'],
  ['SM', 'San Marino', 'Europe/San_Marino', 'it-SM', 43.94, 12.45, '378'],
  ['VA', 'Vatican City', 'Europe/Vatican', 'it-VA', 41.9, 12.45, '379'],
  ['UA', 'Ukraine', 'Europe/Kyiv', 'uk-UA', 50.45, 30.52, '380'],
  ['RS', 'Serbia', 'Europe/Belgrade', 'sr-RS', 44.79, 20.45, '381'],
  ['ME', 'Montenegro', 'Europe/Podgorica', 'sr-ME', 42.44, 19.26, '382'],
  ['XK', 'Kosovo', 'Europe/Belgrade', 'sq-XK', 42.67, 21.17, '383'],
  ['HR', 'Croatia', 'Europe/Zagreb', 'hr-HR', 45.81, 15.98, '385'],
  ['SI', 'Slovenia', 'Europe/Ljubljana', 'sl-SI', 46.06, 14.51, '386'],
  ['BA', 'Bosnia and Herzegovina', 'Europe/Sarajevo', 'bs-BA', 43.86, 18.41, '387'],
  ['MK', 'North Macedonia', 'Europe/Skopje', 'mk-MK', 41.99, 21.43, '389'],
  ['CZ', 'Czechia', 'Europe/Prague', 'cs-CZ', 50.08, 14.44, '420'],
  ['SK', 'Slovakia', 'Europe/Bratislava', 'sk-SK', 48.15, 17.11, '421'],
  ['LI', 'Liechtenstein', 'Europe/Vaduz', 'de-LI', 47.14, 9.52, '423'],
  ['FK', 'Falkland Islands', 'Atlantic/Stanley', 'en-FK', -51.7, -57.85, '500'],
  ['BZ', 'Belize', 'America/Belize', 'en-BZ', 17.5, -88.2, '501'],
  ['GT', 'Guatemala', 'America/Guatemala', 'es-GT', 14.63, -90.51, '502'],
  ['SV', 'El Salvador', 'America/El_Salvador', 'es-SV', 13.7, -89.19, '503'],
  ['HN', 'Honduras', 'America/Tegucigalpa', 'es-HN', 14.07, -87.19, '504'],
  ['NI', 'Nicaragua', 'America/Managua', 'es-NI', 12.11, -86.24, '505'],
  ['CR', 'Costa Rica', 'America/Costa_Rica', 'es-CR', 9.93, -84.09, '506'],
  ['PA', 'Panama', 'America/Panama', 'es-PA', 8.98, -79.52, '507'],
  ['PY', 'Paraguay', 'America/Asuncion', 'es-PY', -25.29, -57.58, '508'],
  ['UY', 'Uruguay', 'America/Montevideo', 'es-UY', -34.9, -56.16, '509'],
  ['GP', 'Guadeloupe', 'America/Guadeloupe', 'fr-GP', 16.25, -61.58, '590'],
  ['BO', 'Bolivia', 'America/La_Paz', 'es-BO', -16.5, -68.15, '591'],
  ['GY', 'Guyana', 'America/Guyana', 'en-GY', 6.8, -58.16, '592'],
  ['EC', 'Ecuador', 'America/Guayaquil', 'es-EC', -2.17, -79.92, '593'],
  ['GF', 'French Guiana', 'America/Cayenne', 'fr-GF', 4.92, -52.33, '594'],
  ['MQ', 'Martinique', 'America/Martinique', 'fr-MQ', 14.64, -61.02, '596'],
  ['SR', 'Suriname', 'America/Paramaribo', 'nl-SR', 5.87, -55.17, '597'],
  ['CW', 'Curaçao', 'America/Curacao', 'nl-CW', 12.11, -68.93, '599'],
  ['TL', 'Timor-Leste', 'Asia/Dili', 'pt-TL', -8.56, 125.56, '670'],
  ['BN', 'Brunei', 'Asia/Brunei', 'ms-BN', 4.89, 114.94, '673'],
  ['NR', 'Nauru', 'Pacific/Nauru', 'en-NR', -0.55, 166.92, '674'],
  ['PG', 'Papua New Guinea', 'Pacific/Port_Moresby', 'en-PG', -9.44, 147.18, '675'],
  ['TO', 'Tonga', 'Pacific/Tongatapu', 'to-TO', -21.14, -175.2, '676'],
  ['SB', 'Solomon Islands', 'Pacific/Guadalcanal', 'en-SB', -9.43, 159.95, '677'],
  ['VU', 'Vanuatu', 'Pacific/Efate', 'bi-VU', -17.73, 168.32, '678'],
  ['FJ', 'Fiji', 'Pacific/Fiji', 'en-FJ', -18.14, 178.44, '679'],
  ['PW', 'Palau', 'Pacific/Palau', 'en-PW', 7.51, 134.62, '680'],
  ['WF', 'Wallis and Futuna', 'Pacific/Wallis', 'fr-WF', -13.91, -177.2, '681'],
  ['CK', 'Cook Islands', 'Pacific/Rarotonga', 'en-CK', -21.21, -159.78, '682'],
  ['NU', 'Niue', 'Pacific/Niue', 'niu-NU', -19.05, -169.92, '683'],
  ['WS', 'Samoa', 'Pacific/Apia', 'sm-WS', -13.83, -171.75, '685'],
  ['KI', 'Kiribati', 'Pacific/Tarawa', 'en-KI', 1.45, 173.0, '686'],
  ['NC', 'New Caledonia', 'Pacific/Noumea', 'fr-NC', -22.28, 166.46, '687'],
  ['TV', 'Tuvalu', 'Pacific/Funafuti', 'tvl-TV', -8.52, 179.2, '688'],
  ['PF', 'French Polynesia', 'Pacific/Tahiti', 'fr-PF', -17.55, -149.57, '689'],
  ['TK', 'Tokelau', 'Pacific/Fakaofo', 'en-TK', -9.4, -171.85, '690'],
  ['FM', 'Micronesia', 'Pacific/Pohnpei', 'en-FM', 6.92, 158.16, '691'],
  ['MH', 'Marshall Islands', 'Pacific/Majuro', 'en-MH', 7.09, 171.38, '692'],
  ['KP', 'North Korea', 'Asia/Pyongyang', 'ko-KP', 39.02, 125.75, '850'],
  ['HK', 'Hong Kong', 'Asia/Hong_Kong', 'zh-HK', 22.32, 114.17, '852'],
  ['MO', 'Macau', 'Asia/Macau', 'zh-MO', 22.2, 113.54, '853'],
  ['KH', 'Cambodia', 'Asia/Phnom_Penh', 'km-KH', 11.56, 104.92, '855'],
  ['LA', 'Laos', 'Asia/Vientiane', 'lo-LA', 17.98, 102.6, '856'],
  ['BD', 'Bangladesh', 'Asia/Dhaka', 'bn-BD', 23.81, 90.41, '880'],
  ['TW', 'Taiwan', 'Asia/Taipei', 'zh-TW', 25.03, 121.57, '886'],
  ['MV', 'Maldives', 'Indian/Maldives', 'dv-MV', 4.18, 73.51, '960'],
  ['LB', 'Lebanon', 'Asia/Beirut', 'ar-LB', 33.89, 35.5, '961'],
  ['JO', 'Jordan', 'Asia/Amman', 'ar-JO', 31.95, 35.93, '962'],
  ['SY', 'Syria', 'Asia/Damascus', 'ar-SY', 33.51, 36.29, '963'],
  ['IQ', 'Iraq', 'Asia/Baghdad', 'ar-IQ', 33.31, 44.37, '964'],
  ['KW', 'Kuwait', 'Asia/Kuwait', 'ar-KW', 29.38, 47.99, '965'],
  ['SA', 'Saudi Arabia', 'Asia/Riyadh', 'ar-SA', 24.71, 46.68, '966'],
  ['YE', 'Yemen', 'Asia/Aden', 'ar-YE', 15.35, 44.21, '967'],
  ['OM', 'Oman', 'Asia/Muscat', 'ar-OM', 23.59, 58.41, '968'],
  ['PS', 'Palestine', 'Asia/Hebron', 'ar-PS', 31.77, 35.23, '970'],
  ['AE', 'United Arab Emirates', 'Asia/Dubai', 'ar-AE', 25.2, 55.27, '971'],
  ['IL', 'Israel', 'Asia/Jerusalem', 'he-IL', 31.78, 35.22, '972'],
  ['BH', 'Bahrain', 'Asia/Bahrain', 'ar-BH', 26.23, 50.59, '973'],
  ['QA', 'Qatar', 'Asia/Qatar', 'ar-QA', 25.29, 51.53, '974'],
  ['BT', 'Bhutan', 'Asia/Thimphu', 'dz-BT', 27.47, 89.64, '975'],
  ['MN', 'Mongolia', 'Asia/Ulaanbaatar', 'mn-MN', 47.89, 106.91, '976'],
  ['NP', 'Nepal', 'Asia/Kathmandu', 'ne-NP', 27.72, 85.32, '977'],
  ['TJ', 'Tajikistan', 'Asia/Dushanbe', 'tg-TJ', 38.56, 68.79, '992'],
  ['TM', 'Turkmenistan', 'Asia/Ashgabat', 'tk-TM', 37.96, 58.38, '993'],
  ['AZ', 'Azerbaijan', 'Asia/Baku', 'az-AZ', 40.41, 49.87, '994'],
  ['GE', 'Georgia', 'Asia/Tbilisi', 'ka-GE', 41.72, 44.79, '995'],
  ['KG', 'Kyrgyzstan', 'Asia/Bishkek', 'ky-KG', 42.87, 74.6, '996'],
  ['UZ', 'Uzbekistan', 'Asia/Tashkent', 'uz-UZ', 41.3, 69.24, '998'],
];

const PROFILES = new Map<string, CountryProfile>(
  ROWS.map(([iso2, name, timezone, locale, latitude, longitude]) => [
    iso2,
    { iso2, name, timezone, locale, latitude, longitude },
  ]),
);

const NAME_ALIASES: Record<string, string> = {
  usa: 'US',
  'united states of america': 'US',
  'united states canada': 'US',
  uk: 'GB',
  'great britain': 'GB',
  'united kingdom': 'GB',
  'russian federation': 'RU',
  'russia kazakhstan': 'RU',
  'ivory coast': 'CI',
  'cabo verde': 'CV',
  'sao tome and principe': 'ST',
  'democratic republic of the congo': 'CD',
  'dr congo': 'CD',
  'congo kinshasa': 'CD',
  'congo brazzaville': 'CG',
  burma: 'MM',
  swaziland: 'SZ',
  macedonia: 'MK',
  'south korea': 'KR',
  'north korea': 'KP',
  'korea republic of': 'KR',
  'viet nam': 'VN',
  laos: 'LA',
  syria: 'SY',
  'iran islamic republic of': 'IR',
  'bolivia plurinational state of': 'BO',
  'venezuela bolivarian republic of': 'VE',
  'moldova republic of': 'MD',
  'united arab emirates': 'AE',
  'palestine state of': 'PS',
  'czech republic': 'CZ',
  'brunei darussalam': 'BN',
  'micronesia federated states of': 'FM',
  'hong kong sar': 'HK',
  'macao sar': 'MO',
};

const normalizeName = (value: string) => value
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

const NAME_TO_ISO = new Map<string, string>();
for (const [iso2, profile] of PROFILES) NAME_TO_ISO.set(normalizeName(profile.name), iso2);
for (const [alias, iso2] of Object.entries(NAME_ALIASES)) NAME_TO_ISO.set(normalizeName(alias), iso2);

const DIAL_TO_ISO = new Map<string, string>();
for (const row of ROWS) {
  if (!DIAL_TO_ISO.has(row[6])) DIAL_TO_ISO.set(row[6], row[0]);
}

const digits = (value?: string) => (value || '').replace(/\D/g, '');

function dialFromPhone(phone?: string) {
  const value = digits(phone);
  for (let length = Math.min(3, value.length); length > 0; length -= 1) {
    const candidate = value.slice(0, length);
    if (DIAL_TO_ISO.has(candidate)) return candidate;
  }
  return '';
}

/** Resolves a number response to one default browser profile for its country. */
export function resolveCountryProfile(input: CountryLookup): CountryProfile | null {
  const code = (input.countryCode || '').trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(code)) {
    const byCode = PROFILES.get(code);
    if (byCode) return byCode;
  }

  const name = normalizeName(input.country || '');
  const byName = NAME_TO_ISO.get(name);
  if (byName) {
    const profile = PROFILES.get(byName);
    if (profile) return profile;
  }

  for (const candidate of [digits(input.dialCode), digits(input.countryCode), dialFromPhone(input.phone)]) {
    if (!candidate) continue;
    const iso2 = DIAL_TO_ISO.get(candidate);
    const profile = iso2 ? PROFILES.get(iso2) : null;
    if (profile) return profile;
  }

  return null;
}
