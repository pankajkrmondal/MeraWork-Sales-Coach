/**
 * Mera Work design tokens for Ant Design.
 * Palette follows mera.work: violet primary, blue→cyan accent, deep navy ink,
 * soft lavender surfaces. Keep CSS variables in global.css in step with these.
 */
export const brand = {
  primary: '#5B3FD6',
  primaryHover: '#6D52E6',
  primaryActive: '#4A2FC0',
  primarySoft: '#F1EEFF',
  accentFrom: '#2F6BFF',
  accentTo: '#17B6DE',
  ink: '#1B1340',
  text: '#3F3B5C',
  muted: '#6E6A8A',
  border: '#ECEAF4',
  surface: '#FFFFFF',
  canvas: '#FAF9FE',
  success: '#22A05C',
  warning: '#E8A317',
  danger: '#E5484D',
  gold: '#B8922E',
};

const headingFont = "'Plus Jakarta Sans', 'Inter', system-ui, sans-serif";
const bodyFont = "'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

const theme = {
  token: {
    colorPrimary: brand.primary,
    colorInfo: brand.primary,
    colorSuccess: brand.success,
    colorWarning: brand.warning,
    colorError: brand.danger,
    colorLink: brand.primary,
    colorLinkHover: brand.primaryHover,
    colorTextBase: brand.ink,
    colorText: brand.text,
    colorTextHeading: brand.ink,
    colorTextSecondary: brand.muted,
    colorBorder: '#E3E0EF',
    colorBorderSecondary: brand.border,
    colorBgLayout: brand.canvas,
    colorBgContainer: brand.surface,
    borderRadius: 10,
    borderRadiusLG: 16,
    borderRadiusSM: 8,
    controlHeight: 38,
    controlHeightLG: 46,
    fontFamily: bodyFont,
    fontSize: 14,
    boxShadowTertiary: '0 1px 2px rgba(27,19,64,0.04), 0 4px 16px rgba(27,19,64,0.04)',
  },
  components: {
    Layout: { headerBg: 'transparent', bodyBg: brand.canvas, headerPadding: '0 24px', headerHeight: 72 },
    Button: {
      fontWeight: 600,
      primaryShadow: '0 8px 20px -6px rgba(91,63,214,0.55)',
      defaultShadow: 'none',
      defaultBorderColor: '#DEDAEC',
      paddingInline: 18,
    },
    Card: { headerFontSize: 16, paddingLG: 24 },
    Menu: {
      horizontalItemSelectedColor: brand.primary,
      itemSelectedColor: brand.primary,
      itemColor: brand.text,
      itemHoverColor: brand.primary,
    },
    Tabs: { itemColor: brand.muted, itemSelectedColor: brand.primary, inkBarColor: brand.primary, titleFontSize: 14 },
    Table: { headerBg: '#F7F6FC', headerColor: brand.muted, rowHoverBg: '#FAF8FF', headerSplitColor: 'transparent' },
    Progress: { defaultColor: brand.primary },
    Steps: { iconSize: 34 },
    Typography: { fontFamilyCode: "'JetBrains Mono', Consolas, monospace" },
    Collapse: { headerBg: '#FBFAFF' },
    Tag: { defaultBg: '#F4F3F9' },
  },
};

export const fonts = { heading: headingFont, body: bodyFont };
export default theme;
