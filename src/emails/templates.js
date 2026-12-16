const { storeName, frontendUrl } = require('../config');

// Same formatting as the storefront: prices are stored in kobo
function naira(kobo) {
  const n = kobo / 100;
  return new Intl.NumberFormat('en-NG', {
    style: 'currency', currency: 'NGN',
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2,
  }).format(n);
}

// Names, products and addresses are typed by people, so never put them into HTML as they are
const esc = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const reference = (order) => order.id.slice(-8).toUpperCase();
const orderUrl = (order) => `${frontendUrl}/orders/${order.id}`;
const firstName = (order) => order.user.name.trim().split(/\s+/)[0];

// Email apps ignore most modern CSS, so everything below is tables with inline styles.
const C = { forest: '#0F5C3F', deep: '#072E21', marigold: '#F2B31A', ink: '#15221C', muted: '#55645C', mist: '#D5DDD4', paper: '#F4F6F1', white: '#FFFFFF' };
const HEADING = "'Trebuchet MS', Verdana, Arial, sans-serif";
const BODY = 'Arial, Helvetica, sans-serif';

const STAGES = ['Paid', 'Shipped', 'Delivered'];

// A three-step bar for orders that are on their way: paid, shipped, delivered
function tracker(reached) {
  const cells = STAGES.map((label, i) => {
    const done = i < reached;
    const current = i === reached - 1;
    return `<td width="33%" style="padding:0 3px">
      <div style="height:6px;background:${done ? C.forest : C.mist};border-radius:3px;font-size:0;line-height:0">&nbsp;</div>
      <div style="padding-top:6px;font-size:12px;color:${current ? C.ink : C.muted};font-weight:${current ? 'bold' : 'normal'}">${label}</div>
    </td>`;
  }).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px"><tr>${cells}</tr></table>`;
}

function itemsHtml(order) {
  const rows = order.items.map((i) => `
    <tr>
      <td style="padding:12px 0;border-bottom:1px solid ${C.mist}">
        <div style="font-weight:bold;font-size:15px">${esc(i.product.name)}</div>
        <div style="color:${C.muted};font-size:13px;padding-top:2px">${i.quantity} × ${esc(naira(i.unitPrice))}</div>
      </td>
      <td align="right" valign="top" style="padding:12px 0;border-bottom:1px solid ${C.mist};font-size:15px;white-space:nowrap">${esc(naira(i.quantity * i.unitPrice))}</td>
    </tr>`).join('');

  // The total sits on a marigold block, echoing the price tags in the store
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0 0">
      <tr><td bgcolor="${C.marigold}" style="background:${C.marigold};padding:14px 18px;border-radius:4px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
          <td style="font-size:15px;font-weight:bold;color:${C.ink}">Total</td>
          <td align="right" style="font-family:${HEADING};font-size:24px;font-weight:bold;color:${C.ink}">${esc(naira(order.total))}</td>
        </tr></table>
      </td></tr>
    </table>`;
}

function addressLines(order) {
  const ship = order.shippingInfo;
  return [ship.fullName, ship.address, `${ship.city}, ${ship.state}`, ship.phone];
}

function textVersion({ heading, intro, order, linkLabel, url }) {
  return [
    heading, '', intro, '',
    `Order reference: ${reference(order)}`, '',
    ...order.items.map((i) => `${i.quantity} × ${i.product.name}  ${naira(i.quantity * i.unitPrice)}`),
    `Total  ${naira(order.total)}`, '',
    'Delivering to:', ...addressLines(order), '',
    `${linkLabel}: ${url}`, '', storeName,
  ].join('\n');
}

function htmlVersion({ heading, intro, order, linkLabel, url, stage, preheader }) {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${esc(heading)}</title>
</head>
<body style="margin:0;padding:0;background:${C.paper};font-family:${BODY};color:${C.ink}">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${esc(preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${C.paper}" style="background:${C.paper}">
    <tr><td align="center" style="padding:24px 12px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
        <tr><td bgcolor="${C.forest}" style="background:${C.forest};padding:20px 28px;border-bottom:4px solid ${C.marigold};border-radius:8px 8px 0 0;font-family:${HEADING};font-size:24px;font-weight:bold;color:${C.paper};letter-spacing:-0.5px">${esc(storeName)}</td></tr>
        <tr><td bgcolor="${C.white}" style="background:${C.white};padding:32px 28px;border-radius:0 0 8px 8px">
          ${stage ? tracker(stage) : ''}
          <h1 style="margin:0 0 12px;font-family:${HEADING};font-size:28px;line-height:1.15;letter-spacing:-0.5px">${esc(heading)}</h1>
          <p style="margin:0 0 24px;font-size:16px;line-height:1.6;color:${C.ink}">${esc(intro)}</p>
          ${itemsHtml(order)}
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:24px 0 0">
            <tr><td bgcolor="${C.paper}" style="background:${C.paper};padding:16px 18px;border-radius:4px;font-size:14px;line-height:1.7">
              <div style="font-weight:bold;padding-bottom:4px">Delivering to</div>
              ${addressLines(order).map(esc).join('<br>')}
            </td></tr>
          </table>
          <table role="presentation" cellpadding="0" cellspacing="0" style="margin:28px 0 0"><tr>
            <td bgcolor="${C.forest}" style="background:${C.forest};border-radius:4px">
              <a href="${esc(url)}" style="display:inline-block;padding:14px 26px;font-family:${HEADING};font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none">${esc(linkLabel)}</a>
            </td>
          </tr></table>
          <p style="margin:24px 0 0;font-size:13px;color:${C.muted}">Order reference ${esc(reference(order))}</p>
        </td></tr>
        <tr><td style="padding:20px 28px;font-size:12px;line-height:1.6;color:${C.muted};text-align:center">
          You are receiving this because you placed an order with ${esc(storeName)}.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

const build = (subject, parts) => ({ subject, text: textVersion(parts), html: htmlVersion(parts) });

module.exports = {
  passwordReset: ({ name, url }) => ({
    subject: 'Reset your password',
    text: `Hi ${name},\n\nWe received a request to reset your ${storeName} password. Use this link within one hour:\n${url}\n\nIf you did not request this, you can ignore this email.`,
    html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Reset your password</title></head>
<body style="margin:0;padding:24px;background:${C.paper};font-family:${BODY};color:${C.ink}">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:${C.white};border-radius:8px">
    <tr><td style="padding:20px 28px;background:${C.forest};border-bottom:4px solid ${C.marigold};border-radius:8px 8px 0 0;font-family:${HEADING};font-size:24px;font-weight:bold;color:${C.paper}">${esc(storeName)}</td></tr>
    <tr><td style="padding:32px 28px">
      <h1 style="margin:0 0 12px;font-family:${HEADING};font-size:28px">Reset your password</h1>
      <p style="font-size:16px;line-height:1.6">Hi ${esc(name)}, we received a request to reset your password. This link expires in one hour.</p>
      <p style="margin:28px 0"><a href="${esc(url)}" style="display:inline-block;padding:14px 26px;background:${C.forest};border-radius:4px;color:#fff;text-decoration:none;font-weight:bold">Reset password</a></p>
      <p style="font-size:13px;line-height:1.6;color:${C.muted}">If you did not request a password reset, you can ignore this email.</p>
    </td></tr>
  </table>
</body></html>`,
  }),

  orderPaid: (order) => build('Your order is confirmed', {
    heading: 'Thank you for your order',
    intro: `Hi ${firstName(order)}, we received your payment. We will start getting your order ready and email you when it ships.`,
    preheader: `We received your payment of ${naira(order.total)}.`,
    order, stage: 1, linkLabel: 'View your order', url: orderUrl(order),
  }),

  orderShipped: (order) => build('Your order is on its way', {
    heading: 'Your order has shipped',
    intro: `Hi ${firstName(order)}, good news: your order is on its way to you.`,
    preheader: 'Your order is on its way.',
    order, stage: 2, linkLabel: 'View your order', url: orderUrl(order),
  }),

  orderDelivered: (order) => build('Your order was delivered', {
    heading: 'Your order was delivered',
    intro: `Hi ${firstName(order)}, your order is marked as delivered. We hope you love it. A review helps other shoppers a lot.`,
    preheader: 'Your order is marked as delivered.',
    order, stage: 3, linkLabel: 'View your order', url: orderUrl(order),
  }),

  orderRefunded: (order) => build('Your refund is on its way', {
    heading: 'We refunded your order',
    intro: `Hi ${firstName(order)}, we sent a refund of ${naira(order.total)} to your original payment method. Depending on your bank, it can take a few working days to show up.`,
    preheader: `A refund of ${naira(order.total)} is on its way.`,
    order, stage: null, linkLabel: 'View your order', url: orderUrl(order),
  }),

  // For you, the store owner
  ownerNewOrder: (order) => build(`New order: ${naira(order.total)}`, {
    heading: 'You have a new paid order',
    intro: `${order.user.name} paid ${naira(order.total)}. It is ready to be prepared.`,
    preheader: `${order.user.name} paid ${naira(order.total)}.`,
    order, stage: 1, linkLabel: 'Open the admin dashboard', url: `${frontendUrl}/admin/orders`,
  }),
};
