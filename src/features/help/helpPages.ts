import {
  BadgeCheck, BarChart3, Bell, Boxes, Building2, Calculator, Carrot, ChefHat, ClipboardCheck, ClipboardList, Contact,
  CreditCard, FileText, Flag, HandPlatter, Landmark, LayoutGrid, Lock, MonitorSmartphone, Package, PackagePlus, Printer,
  QrCode, Receipt, RotateCcw, ScrollText, Search, Send, Settings, ShieldCheck, ShoppingCart, Smartphone, Store, Tags,
  Timer, Truck, Upload, UserPlus, Users, UtensilsCrossed, Wallet, type LucideIcon,
} from 'lucide-react';

export type HelpGroup = 'sell' | 'kitchen' | 'stock' | 'customers' | 'money' | 'team';

export interface HelpPage {
  /** Key under help.pages.* in the locale files. */
  id: string;
  /** Where the page lives; the longest matching prefix wins. */
  paths: string[];
  /** The page to open from "Everything". */
  to: string;
  group: HelpGroup;
  icon: LucideIcon;
  /** One icon per step of help.pages.<id>.f1..f4, drawn by the workflow animation. */
  flow: [LucideIcon, LucideIcon, LucideIcon, LucideIcon];
}

/**
 * Every screen with a guide. Text lives in en.ts / ar.ts (help.pages.<id>); this list only says where each guide
 * applies and how its workflow is drawn, so adding a page is one line here plus its words in both languages.
 */
export const HELP_PAGES: HelpPage[] = [
  { id: 'dashboard', paths: ['/dashboard', '/'], to: '/dashboard', group: 'sell', icon: LayoutGrid, flow: [Receipt, BarChart3, Search, Bell] },
  { id: 'pos', paths: ['/pos'], to: '/pos', group: 'sell', icon: ShoppingCart, flow: [Package, Tags, CreditCard, Printer] },
  { id: 'sales', paths: ['/sales'], to: '/sales', group: 'sell', icon: Receipt, flow: [Search, FileText, RotateCcw, QrCode] },
  { id: 'restaurant', paths: ['/restaurant'], to: '/restaurant', group: 'sell', icon: UtensilsCrossed, flow: [Flag, ShoppingCart, Calculator, Lock] },
  { id: 'kitchen', paths: ['/kitchen'], to: '/kitchen', group: 'kitchen', icon: ChefHat, flow: [CreditCard, ClipboardList, Timer, BadgeCheck] },
  { id: 'collection', paths: ['/collection'], to: '/collection', group: 'kitchen', icon: HandPlatter, flow: [BadgeCheck, Bell, Truck, ClipboardCheck] },
  { id: 'catalog', paths: ['/catalog'], to: '/catalog', group: 'stock', icon: Package, flow: [Boxes, PackagePlus, Tags, ShoppingCart] },
  { id: 'inventory', paths: ['/inventory'], to: '/inventory', group: 'stock', icon: Boxes, flow: [PackagePlus, ShoppingCart, ClipboardCheck, Truck] },
  { id: 'ingredients', paths: ['/ingredients'], to: '/ingredients', group: 'stock', icon: Carrot, flow: [Carrot, ScrollText, ShoppingCart, PackagePlus] },
  { id: 'vendors', paths: ['/vendors'], to: '/vendors', group: 'stock', icon: Store, flow: [Store, Truck, FileText, Wallet] },
  { id: 'customers', paths: ['/customers'], to: '/customers', group: 'customers', icon: Contact, flow: [UserPlus, Receipt, Tags, Wallet] },
  { id: 'discounts', paths: ['/discounts'], to: '/discounts', group: 'customers', icon: Tags, flow: [Tags, ClipboardList, Timer, ShoppingCart] },
  { id: 'finance', paths: ['/finance'], to: '/finance', group: 'money', icon: Landmark, flow: [Receipt, ScrollText, Lock, BarChart3] },
  { id: 'bills', paths: ['/bills'], to: '/bills', group: 'money', icon: FileText, flow: [FileText, BadgeCheck, Wallet, ClipboardCheck] },
  { id: 'zatca', paths: ['/zatca'], to: '/zatca', group: 'money', icon: QrCode, flow: [MonitorSmartphone, ShieldCheck, Send, BadgeCheck] },
  { id: 'users', paths: ['/users'], to: '/users', group: 'team', icon: Users, flow: [UserPlus, ShieldCheck, Building2, Smartphone] },
  { id: 'roles', paths: ['/roles'], to: '/roles', group: 'team', icon: ShieldCheck, flow: [ShieldCheck, ClipboardCheck, BadgeCheck, Users] },
  { id: 'branches', paths: ['/branches'], to: '/branches', group: 'team', icon: Building2, flow: [Building2, ClipboardList, MonitorSmartphone, ShoppingCart] },
  { id: 'devices', paths: ['/devices'], to: '/devices', group: 'team', icon: MonitorSmartphone, flow: [MonitorSmartphone, Smartphone, QrCode, BarChart3] },
  { id: 'company', paths: ['/company'], to: '/company', group: 'team', icon: Store, flow: [ClipboardList, Upload, BadgeCheck, FileText] },
  { id: 'settings', paths: ['/settings'], to: '/settings', group: 'team', icon: Settings, flow: [Settings, ClipboardList, BadgeCheck, Store] },
  { id: 'audit', paths: ['/audit'], to: '/audit', group: 'team', icon: ScrollText, flow: [ClipboardCheck, ScrollText, Search, BadgeCheck] },
  { id: 'profile', paths: ['/profile'], to: '/profile', group: 'team', icon: Users, flow: [ClipboardList, Search, BadgeCheck, ShieldCheck] },
];

export const HELP_GROUPS: HelpGroup[] = ['sell', 'kitchen', 'stock', 'customers', 'money', 'team'];

/** The guide for the screen at `pathname` (longest matching prefix), or null. */
export function helpPageFor(pathname: string): HelpPage | null {
  let best: HelpPage | null = null;
  let bestLength = -1;
  for (const page of HELP_PAGES) {
    for (const path of page.paths) {
      const hit = path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(`${path}/`);
      if (hit && path.length > bestLength) {
        best = page;
        bestLength = path.length;
      }
    }
  }
  return best;
}
