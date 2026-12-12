/**
 * Приложения с поддержкой AmneziaWG по платформам (проверено в декабре 2026, docs/subscriptions.md).
 * «subscription» — принимают ссылку подписки панели и обновляют список серверов сами; «manual» — только конфигурация
 * отдельного клиента (.conf или QR в списке клиентов ноды), без автообновления.
 */

export type AwgPlatform = 'windows' | 'macos' | 'linux' | 'ios' | 'android';

export const AWG_PLATFORMS: { id: AwgPlatform; label: string }[] = [
  { id: 'windows', label: 'Windows' },
  { id: 'macos', label: 'macOS' },
  { id: 'linux', label: 'Linux' },
  { id: 'ios', label: 'iPhone / iPad' },
  { id: 'android', label: 'Android' },
];

export interface AwgClient {
  name: string;
  url: string;
  platforms: AwgPlatform[];
  mode: 'subscription' | 'manual';
  /** Какую ссылку подписки давать (для mode = subscription) */
  link?: string;
  /** Поддержка AmneziaWG 3.x — новые ноды панели ставятся на 3.x */
  awg3: string;
  note?: string;
}

/** Клиенты на ядре mihomo понимают AmneziaWG 3.x с mihomo 1.19.30 — старые сборки подключаются только к нодам 1.x */
const MIHOMO_AWG3 = 'с ядром mihomo 1.19.30 и новее';

export const AWG_CLIENTS: AwgClient[] = [
  {
    name: 'Incy',
    url: 'https://incy.cc',
    platforms: ['ios', 'android', 'windows', 'macos', 'linux'],
    mode: 'subscription',
    link: 'Основная ссылка (или JSON)',
    awg3: 'да (3.0 и 3.1)',
    note: 'Универсальный клиент для всех платформ (включая Android TV / Apple TV): понимает смешанные подписки AmneziaWG + VLESS, название, описание, объявление и ссылки поддержки.',
  },
  {
    name: 'Hiddify',
    url: 'https://hiddify.com',
    platforms: ['android', 'ios', 'windows', 'macos', 'linux'],
    mode: 'subscription',
    link: 'Основная ссылка (формат Hiddify / sing-box определяется сам) или ?format=singbox',
    awg3: 'да (в свежем Hiddify / hiddify-sing-box v5)',
    note: 'Панель автоматически отдаёт Hiddify профиль sing-box JSON с AmneziaWG (endpoints type: awg) и VLESS Reality.',
  },
  {
    name: 'Clash Mi',
    url: 'https://github.com/KaringX/clashmi',
    platforms: ['ios', 'macos', 'android', 'windows'],
    mode: 'subscription',
    link: 'Основная ссылка (формат mihomo определяется сам) или ?format=clash',
    awg3: MIHOMO_AWG3,
    note: 'Клиент на ядре mihomo с поддержкой AmneziaWG на iOS/macOS, Android и Windows (включая deep link clashmi://).',
  },
  {
    name: 'FlClash',
    url: 'https://github.com/chen08209/FlClash',
    platforms: ['android', 'windows', 'macos', 'linux'],
    mode: 'subscription',
    link: 'Основная ссылка (формат mihomo определяется сам) или ссылка mihomo',
    awg3: MIHOMO_AWG3,
    note: 'Кроссплатформенный клиент на ядре mihomo с поддержкой маршрутизации «Напрямую, мимо VPN» и автопереключения.',
  },
  {
    name: 'FlClashX',
    url: 'https://github.com/flclashx/FlClashX',
    platforms: ['android', 'windows', 'macos', 'linux'],
    mode: 'subscription',
    link: 'Основная ссылка (формат mihomo определяется сам) или ссылка mihomo',
    awg3: 'да (встроен mihomo 1.19.35)',
    note: 'Форк FlClash со свежим ядром mihomo и поддержкой заголовков оформления подписок.',
  },
  {
    name: 'Clash Verge Rev',
    url: 'https://github.com/clash-verge-rev/clash-verge-rev',
    platforms: ['windows', 'macos', 'linux'],
    mode: 'subscription',
    link: 'Основная ссылка (формат mihomo определяется сам) или ссылка mihomo',
    awg3: MIHOMO_AWG3,
    note: 'Десктопный клиент на ядре mihomo с TUN-режимом; версию ядра можно обновить или переключить прямо в настройках.',
  },
  {
    name: 'Clash Party (Mihomo Party)',
    url: 'https://github.com/mihomo-party-org/clash-party',
    platforms: ['windows', 'macos', 'linux'],
    mode: 'subscription',
    link: 'Основная ссылка (формат mihomo определяется сам) или ссылка mihomo',
    awg3: MIHOMO_AWG3,
    note: 'Лёгкий десктопный клиент на ядре mihomo с поддержкой автообновления профилей и правил маршрутизации.',
  },
  {
    name: 'Sparkle',
    url: 'https://github.com/xishang0128/sparkle',
    platforms: ['windows', 'macos', 'linux'],
    mode: 'subscription',
    link: 'Основная ссылка (формат mihomo определяется сам) или ссылка mihomo',
    awg3: MIHOMO_AWG3,
    note: 'Современный десктопный GUI на ядре mihomo с поддержкой автообновления профилей.',
  },
  {
    name: 'Koala Clash',
    url: 'https://github.com/coolcoala/koala-clash',
    platforms: ['windows', 'macos', 'linux'],
    mode: 'subscription',
    link: 'Основная ссылка (формат mihomo определяется сам) или ссылка mihomo',
    awg3: 'да (встроен mihomo 1.19.35)',
    note: 'Десктопный клиент с TUN-режимом из коробки и встроенным ядром mihomo 1.19.35.',
  },
  {
    name: 'Clash Nyanpasu',
    url: 'https://github.com/libnyanpasu/clash-nyanpasu',
    platforms: ['windows', 'macos', 'linux'],
    mode: 'subscription',
    link: 'Основная ссылка или ?format=clash',
    awg3: MIHOMO_AWG3,
    note: 'Мульти-ядерный десктопный клиент с поддержкой mihomo.',
  },
  {
    name: 'Clash Meta for Android',
    url: 'https://github.com/MetaCubeX/ClashMetaForAndroid',
    platforms: ['android'],
    mode: 'subscription',
    link: 'Основная ссылка или ?format=clash',
    awg3: MIHOMO_AWG3,
  },
  {
    name: 'Throne (ex-NekoRay)',
    url: 'https://github.com/throneproj/Throne',
    platforms: ['windows', 'macos', 'linux'],
    mode: 'subscription',
    link: 'Ссылка ?format=singbox или импорт .conf / vpn://',
    awg3: 'да (2.0–3.1)',
    note: 'Десктопный клиент на форке sing-box с нативной поддержкой AmneziaWG 3.x и встроенным генератором I1.',
  },
  {
    name: 'Karing',
    url: 'https://github.com/KaringX/karing',
    platforms: ['ios', 'android', 'windows', 'macos', 'linux'],
    mode: 'subscription',
    link: 'Ссылка ?format=clash или ?format=singbox',
    awg3: 'да на Windows / Android / iOS (на macOS открыт баг AWG 3.1)',
    note: 'Универсальный клиент на ядре sing-box; на AWG 2.0 работает везде, на AWG 3.1 под macOS возможен таймаут рукопожатия.',
  },
  {
    name: 'AmneziaVPN',
    url: 'https://amnezia.org',
    platforms: ['windows', 'macos', 'linux', 'ios', 'android'],
    mode: 'manual',
    awg3: 'да, с версии 5.0.1.5',
    note: 'Ссылки подписки не принимает: импорт .conf-файла или QR-кода клиента.',
  },
  {
    name: 'AmneziaWG',
    url: 'https://docs.amnezia.org/documentation/alternative-clients/',
    platforms: ['windows', 'macos', 'ios', 'android'],
    mode: 'manual',
    awg3: 'да (3.1)',
    note: 'Официальное лёгкое приложение: «Import tunnel(s) from file» или QR-код.',
  },
  {
    name: 'amneziawg-tools (awg-quick)',
    url: 'https://github.com/amnezia-vpn/amneziawg-tools',
    platforms: ['linux'],
    mode: 'manual',
    awg3: 'да (3.1)',
    note: 'Консольный клиент: awg-quick up ./клиент.conf.',
  },
  {
    name: 'WireSock Secure Connect',
    url: 'https://www.wiresock.net/wiresock-secure-connect',
    platforms: ['windows'],
    mode: 'manual',
    awg3: 'да (с v3.9.4.1+)',
    note: 'Клиент для Windows с гибким раздельным туннелированием по приложениям; импорт .conf.',
  },
  {
    name: 'WG Tunnel',
    url: 'https://wgtunnel.com',
    platforms: ['android'],
    mode: 'manual',
    awg3: 'да (2.0–3.1)',
    note: 'Свободный клиент WireGuard и AmneziaWG с автоподключением и STUN-мимикрией; импорт .conf или QR.',
  },
  {
    name: 'DefaultVPN',
    url: 'https://docs.amnezia.org/documentation/alternative-clients/',
    platforms: ['ios'],
    mode: 'manual',
    awg3: 'не указано',
    note: 'Бесплатный клиент для iOS 16+ с поддержкой AmneziaWG; импорт .conf.',
  },
];

/** Популярные приложения, с которыми подписки AmneziaWG панели не работают */
export const AWG_UNSUPPORTED: { name: string; reason: string }[] = [
  { name: 'Happ, v2rayN, v2rayNG, Streisand', reason: 'получают от панели только VLESS-ноды (формат v2ray), AmneziaWG в этих приложениях не поддерживается' },
];
