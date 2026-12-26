import { sameRequestNextTry } from '../shared/retry';
import { sellerPostage, sellerReceives } from '../shared/seller-postage';
import { trackingLink } from '../shared/tracking';
import { maxPhotoBytes } from '../shared/listing-options';

const maxIssuePhotos = 4; // per person, enforced by the database
type Order = {
  id: string;
  listing_id: string;
  buyer_id: string;
  seller_id: string;
  title: string;
  item_pence: number;
  fee_pence: number;
  delivery_pence: number;
  /** The postage service the buyer chose, where there was a choice. */
  postage_name?: string | null;
  /** When Relofted bought the postage label, and when it was cancelled unused. */
  label_at?: string | null;
  label_cancelled_at?: string | null;
  total_pence: number;
  status: string;
  funds: string;
  expires_at: string;
  dispatch_by: string | null;
  tracking: string | null;
  release_at: string | null;
  issue: string | null;
  created_at: string;
  return_address?: string | null;
  return_by?: string | null;
  return_tracking?: string | null;
  return_posted_at?: string | null;
  return_escalated_at?: string | null;
  partial_offer_pence?: number | null;
  partial_item_pence?: number | null;
  partial_refund_pence?: number | null;
  return_label_at?: string | null;
};
type IssuePhoto = { id: string; order_id: string; uploader_id: string };
type Address = { order_id: string; name: string; line1: string; line2: string | null; city: string; postcode: string };
type Quote = {
  title: string;
  item_pence: number;
  fee_pence: number;
  delivery_pence: number;
  total_pence: number;
  hold_hours: number;
};
/** A postage service the buyer can choose, at its full price. */
export type PostageOption = { code: string; carrier: string; name: string; pence: number };
type Api = <T>(path: string, options?: RequestInit) => Promise<T>;

export function setupOrders(
  api: Api,
  user: () => string | undefined,
  signIn: () => void,
  photoUrl: (path: string) => Promise<string | null>,
) {
  const el = (id: string) => document.getElementById(id)!;
  const dialog = el('orders-dialog') as HTMLDialogElement;
  const status = (text: string) => {
    el('orders-status').textContent = text;
  };
  const money = (pence: number) =>
    new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(pence / 100);
  const when = (iso: string) =>
    new Intl.DateTimeFormat('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  const message = (error: unknown) => (error instanceof Error ? error.message : 'Please try again.');
  let enabled = false;
  let generation = 0;
  let busy = false;
  // One request ID per listing, kept until it succeeds, so a retried click cannot create two orders.
  const requests = new Map<string, string>();

  function add<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text = '', className = '') {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }
  /** A tracking line, with a link to the carrier's tracking page when the carrier is recognised. */
  function tracked(parent: HTMLElement, label: string, entered?: string | null) {
    if (!entered) return;
    const line = add(parent, 'p', `${label}: ${entered}`);
    const href = trackingLink(entered);
    if (!href) return;
    line.append(' · ');
    const link = add(line, 'a', 'Track parcel');
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  }
  function button(parent: HTMLElement, text: string, action: () => Promise<void>, dark = false) {
    const node = add(parent, 'button', text, `button ${dark ? 'button-dark' : 'button-outline'}`);
    node.type = 'button';
    node.onclick = () => void run(action);
    return node;
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    const gen = generation;
    dialog.querySelectorAll<HTMLButtonElement>('button:not([data-close-dialog])').forEach(node => {
      node.disabled = true;
    });
    try {
      await action();
    } catch (error) {
      if (gen === generation) status(message(error));
    } finally {
      busy = false;
      dialog.querySelectorAll<HTMLButtonElement>('button').forEach(node => {
        node.disabled = false;
      });
    }
  }
  const act = (order: Order, action: string, text?: string) => async () => {
    status('');
    await api(`/api/orders/${order.id}/${action}`, {
      method: 'POST',
      body: JSON.stringify(text === undefined ? {} : { text }),
    });
    await load();
  };

  /** A button that first reveals a text box, then sends what was typed with the action. */
  function prompted(
    parent: HTMLElement,
    order: Order,
    action: string,
    label: string,
    placeholder: string,
    minLength: number,
    open = false,
  ) {
    const input = add(parent, 'input');
    input.placeholder = placeholder;
    input.maxLength = 300;
    input.hidden = !open;
    input.setAttribute('aria-label', placeholder);
    button(
      parent,
      label,
      async () => {
        if (input.hidden) {
          input.hidden = false;
          input.focus();
          status(`${placeholder}, then press "${label}" again.`);
          return;
        }
        if (input.value.trim().length < minLength) {
          status(`${placeholder} first.`);
          input.focus();
          return;
        }
        await act(order, action, input.value.trim())();
      },
      open,
    );
  }

  function describe(order: Order, buying: boolean, payoutsEnabled: boolean) {
    const expired = order.status === 'awaiting_payment' && Date.parse(order.expires_at) <= Date.now();
    if (expired || order.status === 'expired')
      return order.funds === 'none'
        ? 'Checkout expired. Nothing was charged.'
        : 'Checkout expired; your payment is being refunded.';
    switch (order.status) {
      case 'awaiting_payment':
        return buying
          ? `Reserved for you until ${when(order.expires_at)}. Not yet paid.`
          : 'A buyer is at the checkout.';
      case 'paid':
        return buying
          ? `Paid. Relofted is holding your payment. The seller must post it by ${when(order.dispatch_by!)} or you are refunded automatically.`
          : `Sold. The buyer's payment is held by Relofted. Post it with tracking by ${when(order.dispatch_by!)} or the order is refunded.`;
      case 'dispatched':
        return buying
          ? 'Posted. Your payment stays held until you have received the item and had time to check it.'
          : 'Posted. You are paid after the buyer receives the item and the checking period ends.';
      case 'delivered':
        return buying
          ? `Received. Check your item: the seller is paid on ${when(order.release_at!)} unless you report a problem first.`
          : `Delivered. Your payment is released on ${when(order.release_at!)} unless the buyer reports a problem.`;
      case 'disputed':
        if (order.return_escalated_at)
          return 'Relofted support has been asked to decide. The payment stays frozen until they do.';
        if (order.return_posted_at)
          return buying
            ? 'You have posted the item back. You are refunded in full when the seller confirms it has arrived, or automatically if they do not respond once it has had time to arrive.'
            : 'The buyer has posted the item back. When it arrives, check it and confirm below so the buyer is refunded. If it does not arrive or is not what you sent, ask Relofted to decide. If you do neither, the buyer is refunded automatically.';
        if (order.return_by) {
          if (buying)
            return order.return_label_at
              ? `The seller has asked for the item back and paid for the return. Download the prepaid label below, attach it to the parcel, post it by ${when(order.return_by)} and enter the tracking number. If you do not, the seller is paid.`
              : `The seller has asked for the item back. Post it to the return address below with a tracked service by ${when(order.return_by)} and enter the tracking number. Return postage is paid by you, unless the seller adds a prepaid label here. If you do not post it in time, the seller is paid.`;
          return order.return_label_at
            ? `You asked for the item back and added a prepaid return label. The buyer must post it by ${when(order.return_by)}, or the problem is closed and you are paid.`
            : `You asked for the item back. The buyer pays the return postage unless you add a prepaid return label below. They must post it with tracking by ${when(order.return_by)}, or the problem is closed and you are paid.`;
        }
        if (order.partial_offer_pence) {
          const offer = order.partial_offer_pence;
          const back = offer + Math.round((order.fee_pence * offer) / order.item_pence);
          return buying
            ? `The seller has offered a partial refund: you keep the item and get ${money(back)} back (${money(offer)} of the item price plus the same share of the buyer protection fee). Accept or decline below.`
            : `You offered a partial refund of ${money(offer)}. If the buyer accepts, they keep the item and you are paid ${money(order.item_pence + order.delivery_pence - offer)}.`;
        }
        return buying
          ? 'You reported a problem, so the payment is frozen. The seller can refund you in full, offer a partial refund, or ask for the item back first. If you cannot agree, ask Relofted to decide.'
          : 'The buyer reported a problem, so the payment is frozen. Refund the buyer in full, offer a partial refund so they keep the item, or ask for the item back first. If you cannot agree, ask Relofted to decide.';
      case 'completed':
        if (buying && order.partial_refund_pence)
          return `Complete. You kept the item and agreed a partial refund of ${money(order.partial_refund_pence)}, which goes back to your original payment method.`;
        if (buying) return 'Complete. Thank you for buying on Relofted.';
        if (order.funds === 'released') return 'Complete. Your payment has been sent to your payout account.';
        return payoutsEnabled
          ? 'Complete. Your payment is on its way to your payout account.'
          : 'Complete. Set up payouts above to receive your payment.';
      case 'cancelled':
        if (order.funds === 'refunded')
          return buying ? 'Cancelled and refunded in full.' : 'Cancelled. The buyer was refunded.';
        if (order.funds === 'refund_due')
          return buying ? 'Cancelled. Your full refund is on its way.' : 'Cancelled. The buyer is being refunded.';
        return 'Cancelled. Nothing was charged.';
      default:
        return order.status;
    }
  }

  function renderOrder(
    parent: HTMLElement,
    order: Order,
    address: Address | undefined,
    payoutsEnabled: boolean,
    canReview: boolean,
    issuePhotos: IssuePhoto[],
    issuePhotosEnabled: boolean,
  ) {
    const buying = order.buyer_id === user();
    const row = add(parent, 'section', '', 'order-row');
    const picture = add(row, 'img', '', 'order-photo');
    picture.alt = '';
    picture.hidden = true;
    void photoUrl(`/api/orders/${order.id}/photo`).then(url => {
      if (url) {
        picture.src = url;
        picture.hidden = false;
      }
    });
    add(row, 'h4', order.title);
    add(row, 'p', describe(order, buying, payoutsEnabled));
    add(
      row,
      'p',
      buying
        ? `Item ${money(order.item_pence)} + buyer protection ${money(order.fee_pence)} + ${order.postage_name ? `postage by ${order.postage_name}` : 'tracked delivery'} ${money(order.delivery_pence)} = ${money(order.total_pence)}`
        : sellerReceives(order),
      'order-amounts',
    );
    const posting = sellerPostage(order);
    if (!buying && order.status === 'paid' && posting !== 'own')
      add(
        row,
        'p',
        posting === 'label'
          ? `Relofted has bought the postage label (${order.postage_name}). Download and print it, fix it to the parcel and hand the parcel to the carrier. Then press "I have posted it".`
          : `The buyer chose postage by ${order.postage_name}. Relofted is buying the label: it appears here within a few minutes. If you post another way, enter the carrier and tracking number.`,
      );
    tracked(row, 'Tracking', order.tracking);
    if (order.issue) add(row, 'p', `Reported problem: ${order.issue}`);
    if (issuePhotos.length) {
      const gallery = add(row, 'div', '', 'issue-photos');
      issuePhotos.forEach((photo, index) => {
        const mine = photo.uploader_id === user();
        const link = add(gallery, 'a');
        link.target = '_blank';
        link.rel = 'noopener';
        const picture = add(link, 'img');
        picture.alt = `Photo ${index + 1} of the problem, added by ${mine ? 'you' : buying ? 'the seller' : 'the buyer'}`;
        void photoUrl(`/api/orders/${order.id}/issue-photos/${photo.id}`).then(url => {
          if (!url) return;
          picture.src = url;
          link.href = url;
        });
      });
    }
    // While the problem is open, each side can add photos as evidence.
    if (
      issuePhotosEnabled &&
      order.status === 'disputed' &&
      issuePhotos.filter(photo => photo.uploader_id === user()).length < maxIssuePhotos
    ) {
      const label = add(row, 'label', buying ? 'Add a photo of the problem ' : 'Add a photo ', 'issue-photo-add');
      const input = add(label, 'input');
      input.type = 'file';
      input.accept = 'image/jpeg,image/png,image/webp';
      input.addEventListener('change', async () => {
        const file = input.files?.[0];
        if (!file || busy) return;
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > maxPhotoBytes) {
          status('Choose a JPEG, PNG or WebP photo up to 8 MB.');
          input.value = '';
          return;
        }
        busy = true;
        input.disabled = true;
        status('Uploading photo…');
        try {
          await api(`/api/orders/${order.id}/issue-photos`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: file,
          });
          status('Photo added.');
          await load();
        } catch (error) {
          status(message(error));
          input.disabled = false;
          input.value = '';
        } finally {
          busy = false;
        }
      });
    }
    if (order.return_address) add(row, 'p', `${buying ? 'Return to' : 'Your return address'}: ${order.return_address}`);
    tracked(row, 'Return tracking', order.return_tracking);
    if (address)
      add(
        row,
        'p',
        `${buying ? 'Delivering to' : 'Post to'}: ${[address.name, address.line1, address.line2, address.city, address.postcode].filter(Boolean).join(', ')}`,
      );
    const actions = add(row, 'div', '', 'order-actions');
    const live = order.status !== 'awaiting_payment' || Date.parse(order.expires_at) > Date.now();
    if (buying && order.status === 'awaiting_payment' && live) {
      button(
        actions,
        `Pay ${money(order.total_pence)}`,
        async () => {
          const data = await api<{ checkout_url: string }>(`/api/orders/${order.id}/pay`, {
            method: 'POST',
            body: '{}',
          });
          location.assign(data.checkout_url);
        },
        true,
      );
      button(actions, 'Cancel', act(order, 'cancel'));
    }
    if (!buying && order.status === 'paid' && posting === 'label') {
      const link = add(actions, 'a', 'Download postage label', 'button button-dark');
      link.hidden = true;
      void photoUrl(`/api/orders/${order.id}/label`).then(url => {
        if (!url) return;
        link.href = url;
        link.download = 'relofted-postage-label.pdf';
        link.hidden = false;
      });
      // The server fills in the label's own tracking number.
      button(actions, 'I have posted it', act(order, 'dispatch'), true);
    } else if (!buying && order.status === 'paid') {
      const input = add(actions, 'input');
      input.placeholder = 'Carrier and tracking number';
      input.maxLength = 100;
      input.setAttribute('aria-label', 'Carrier and tracking number');
      button(
        actions,
        'Mark as posted',
        async () => {
          if (input.value.trim().length < 6) {
            status('Enter the carrier and tracking number. Tracked postage is required.');
            return;
          }
          await act(order, 'dispatch', input.value.trim())();
        },
        true,
      );
    }
    if (buying && order.status === 'dispatched')
      button(actions, 'I have received it', act(order, 'confirm_delivery'), true);
    if (buying && order.status === 'delivered')
      button(actions, 'All good — pay the seller now', act(order, 'accept'), true);
    if (buying && ['dispatched', 'delivered'].includes(order.status)) {
      const input = add(actions, 'input');
      input.placeholder = 'Describe the problem';
      input.maxLength = 2000;
      input.hidden = true;
      input.setAttribute('aria-label', 'Describe the problem');
      button(actions, 'Report a problem', async () => {
        if (input.hidden) {
          input.hidden = false;
          input.focus();
          status('Describe the problem, then press Report a problem again. This pauses payment to the seller.');
          return;
        }
        if (!input.value.trim()) {
          status('Describe the problem first.');
          return;
        }
        await act(order, 'report_issue', input.value.trim())();
      });
    }
    // Settling a reported problem. Card disputes and stopped payouts are support-only; the server refuses these there.
    if (order.status === 'disputed' && order.funds === 'held' && order.return_escalated_at !== undefined) {
      const decided = Boolean(order.return_escalated_at);
      if (buying) {
        if (order.partial_offer_pence) {
          const offer = order.partial_offer_pence;
          const back = offer + Math.round((order.fee_pence * offer) / order.item_pence);
          button(actions, `Accept ${money(back)} and keep the item`, act(order, 'accept_partial', String(offer)), true);
          button(actions, 'Decline the offer', act(order, 'decline_partial'));
        }
        if (order.return_label_at && order.return_by && !order.return_posted_at) {
          const link = add(actions, 'a', 'Download prepaid return label', 'button button-dark');
          link.hidden = true;
          // The time in the address makes a replaced label download fresh rather than from the cache.
          void photoUrl(`/api/orders/${order.id}/return-label?v=${encodeURIComponent(order.return_label_at)}`).then(
            url => {
              if (!url) return;
              link.href = url;
              link.download = 'relofted-return-label';
              link.hidden = false;
            },
          );
        }
        if (order.return_by && !order.return_posted_at)
          prompted(actions, order, 'return_posted', 'I have posted it back', 'Carrier and tracking number', 6, true);
        if (!order.return_posted_at)
          button(actions, 'Withdraw the problem and pay the seller', async () => {
            if (confirm('Withdraw the problem? The seller will be paid and this cannot be undone.'))
              await act(order, 'withdraw')();
          });
      } else {
        button(
          actions,
          order.return_posted_at ? 'Item received back: refund the buyer' : 'Refund the buyer',
          async () => {
            if (confirm(`Refund ${money(order.total_pence)} to the buyer? This cannot be undone.`))
              await act(order, 'refund')();
          },
          Boolean(order.return_posted_at),
        );
        if (!order.return_by && !decided && order.partial_offer_pence !== undefined) {
          const input = add(actions, 'input');
          input.type = 'number';
          input.min = '0.01';
          input.step = '0.01';
          input.max = ((order.item_pence - 1) / 100).toFixed(2);
          input.placeholder = 'Amount in £';
          input.hidden = true;
          input.setAttribute('aria-label', 'Partial refund amount in pounds');
          button(
            actions,
            order.partial_offer_pence ? 'Change partial refund offer' : 'Offer a partial refund',
            async () => {
              if (input.hidden) {
                input.hidden = false;
                input.focus();
                status(
                  `Enter how much of the ${money(order.item_pence)} item price to give back. The buyer keeps the item if they accept. Then press the button again.`,
                );
                return;
              }
              const pence = Math.round(Number(input.value) * 100);
              if (!Number.isFinite(pence) || pence < 1 || pence >= order.item_pence) {
                status(
                  `Enter an amount above £0 and below ${money(order.item_pence)}. To give everything back, refund in full.`,
                );
                input.focus();
                return;
              }
              await act(order, 'offer_partial', String(pence))();
            },
          );
        }
        if (!order.return_by && !decided)
          prompted(
            actions,
            order,
            'request_return',
            'Ask for the item back',
            'Name and full address to send it back to',
            10,
          );
        // The seller may pay for the return by giving the buyer a prepaid label.
        if (order.return_by && !order.return_posted_at && !decided && order.return_label_at !== undefined) {
          const label = add(
            actions,
            'label',
            order.return_label_at
              ? 'Prepaid return label added. Replace it '
              : 'Pay for the return: add a prepaid return label (PDF, PNG or JPEG) ',
            'issue-photo-add',
          );
          const input = add(label, 'input');
          input.type = 'file';
          input.accept = 'application/pdf,image/png,image/jpeg';
          input.addEventListener('change', async () => {
            const file = input.files?.[0];
            if (!file || busy) return;
            if (!file.size || file.size > 2 * 1024 * 1024) {
              status('Choose the label as a PDF, PNG or JPEG file up to 2 MB.');
              input.value = '';
              return;
            }
            busy = true;
            input.disabled = true;
            status('Uploading label…');
            try {
              await api(`/api/orders/${order.id}/return-label`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: file,
              });
              status('Return label added. The buyer has been told it is there.');
              await load();
            } catch (error) {
              status(message(error));
              input.disabled = false;
              input.value = '';
            } finally {
              busy = false;
            }
          });
        }
      }
      if (!decided)
        prompted(actions, order, 'escalate', 'Ask Relofted to decide', 'What do you need Relofted to decide?', 1);
    }
    if (canReview) {
      const rating = add(actions, 'select');
      rating.setAttribute('aria-label', 'Rating');
      for (const [value, label] of [
        ['5', '5 - Excellent'],
        ['4', '4 - Good'],
        ['3', '3 - OK'],
        ['2', '2 - Poor'],
        ['1', '1 - Bad'],
      ]) {
        const option = add(rating, 'option', label);
        option.value = value;
      }
      const comment = add(actions, 'input');
      comment.placeholder = buying ? 'How was the seller? (optional)' : 'How was the buyer? (optional)';
      comment.maxLength = 500;
      comment.setAttribute('aria-label', 'Review comment');
      button(actions, 'Leave review', async () => {
        await api(`/api/orders/${order.id}/review`, {
          method: 'POST',
          body: JSON.stringify({ rating: Number(rating.value), comment: comment.value.trim() }),
        });
        status('Thank you. Your review has been posted.');
        await load();
      });
    }
    if (!actions.childElementCount) actions.remove();
  }

  /** Seller tax details for HMRC reporting: asked for only when needed, and editable once saved. */
  async function loadTax(gen: number, selling: boolean) {
    const box = el('orders-tax');
    const form = el('tax-form') as HTMLFormElement;
    box.replaceChildren();
    form.hidden = true;
    const data = await api<{
      tax: { needed: boolean; saved: boolean; tax_id_type: string | null; tax_id_last4: string | null } | null;
    }>('/api/me/tax').catch(() => ({ tax: null }));
    if (gen !== generation || !data.tax) return;
    const tax = data.tax;
    if (tax.needed) {
      add(
        box,
        'p',
        'Selling your own used equipment normally means no tax to pay. But once a seller reaches 30 sales or £1,700 in a year, the law requires marketplaces to share their details with HMRC. You are getting close, so add yours now so buyers can keep buying your items.',
      );
      form.hidden = false;
    } else if (tax.saved) {
      add(
        box,
        'p',
        `Tax details saved (${tax.tax_id_type === 'utr' ? 'UTR' : 'National Insurance number'} ending ${tax.tax_id_last4}).`,
      );
      button(box, 'Update tax details', async () => {
        form.hidden = false;
      });
    } else if (selling) add(box, 'p', 'If you sell a lot, we will ask for your tax details here.');
  }
  el('tax-form').addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      await api('/api/me/tax', {
        method: 'PUT',
        body: JSON.stringify({
          legal_name: (el('tax-name') as HTMLInputElement).value.trim(),
          date_of_birth: (el('tax-dob') as HTMLInputElement).value,
          address: (el('tax-address') as HTMLTextAreaElement).value.trim(),
          tax_id_type: (el('tax-type') as HTMLSelectElement).value,
          tax_id: (el('tax-id') as HTMLInputElement).value.trim(),
        }),
      });
      (el('tax-form') as HTMLFormElement).reset();
      status('Tax details saved.');
      await load();
    });
  });

  /** The seller's private sending address, printed on postage labels as the sender. */
  type SendingAddress = { name: string; line1: string; line2: string; city: string; postcode: string; phone: string };
  const sendingFields = ['name', 'line1', 'line2', 'city', 'postcode', 'phone'] as const;
  async function loadSending(gen: number) {
    const box = el('orders-sending');
    const form = el('sending-form') as HTMLFormElement;
    box.replaceChildren();
    form.hidden = true;
    const data = await api<{ address: SendingAddress | null; available?: boolean }>('/api/me/sending-address').catch(
      () => ({ address: null, available: false }),
    );
    if (gen !== generation || data.available === false) return;
    const fill = (address: SendingAddress | null) => {
      for (const field of sendingFields)
        (el(`sending-${field}`) as HTMLInputElement).value = address ? address[field] : '';
    };
    if (data.address) {
      const { name, line1, line2, city, postcode } = data.address;
      add(box, 'p', `Sending address: ${[name, line1, line2, city, postcode].filter(Boolean).join(', ')}`);
      button(box, 'Change sending address', async () => {
        fill(data.address);
        form.hidden = false;
      });
    } else {
      add(box, 'p', 'Add the address you post from. It goes on your postage labels when you sell.');
      button(box, 'Add sending address', async () => {
        fill(null);
        form.hidden = false;
      });
    }
  }
  el('sending-form').addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      const body: Record<string, string> = {};
      for (const field of sendingFields) body[field] = (el(`sending-${field}`) as HTMLInputElement).value.trim();
      await api('/api/me/sending-address', { method: 'PUT', body: JSON.stringify(body) });
      status('Sending address saved.');
      await load();
    });
  });

  async function load() {
    const gen = generation;
    const data = await api<{
      orders: Order[];
      addresses: Address[];
      payouts: { started: boolean; enabled: boolean };
      reviewsEnabled?: boolean;
      reviewed?: string[];
      issuePhotos?: IssuePhoto[];
      issuePhotosEnabled?: boolean;
    }>('/api/orders');
    if (gen !== generation) return;
    const purchases = el('orders-purchases'),
      sales = el('orders-sales'),
      payouts = el('orders-payouts');
    purchases.replaceChildren();
    sales.replaceChildren();
    payouts.replaceChildren();
    const addressByOrder = new Map(data.addresses.map(address => [address.order_id, address]));
    const selling = data.orders.filter(order => order.seller_id === user());
    if (data.payouts.enabled)
      add(payouts, 'p', 'Payouts are set up. Sale proceeds are sent to your bank account after each order completes.');
    else {
      add(
        payouts,
        'p',
        selling.length
          ? 'Set up payouts to receive the money from your sales. Your money is held until you do.'
          : 'Selling? Set up payouts first. Buyers can only buy your items once you can be paid.',
      );
      button(
        payouts,
        data.payouts.started ? 'Continue payout setup' : 'Set up payouts',
        async () => {
          const link = await api<{ url: string }>('/api/payouts/onboard', { method: 'POST', body: '{}' });
          location.assign(link.url);
        },
        selling.length > 0,
      );
    }
    await loadTax(gen, selling.length > 0);
    await loadSending(gen);
    const reviewed = new Set(data.reviewed || []);
    for (const order of data.orders)
      renderOrder(
        order.buyer_id === user() ? purchases : sales,
        order,
        addressByOrder.get(order.id),
        data.payouts.enabled,
        Boolean(data.reviewsEnabled) && order.status === 'completed' && !reviewed.has(order.id),
        (data.issuePhotos || []).filter(photo => photo.order_id === order.id),
        Boolean(data.issuePhotosEnabled),
      );
    if (!purchases.childElementCount) purchases.textContent = 'No purchases yet.';
    if (!sales.childElementCount) sales.textContent = 'No sales yet.';
  }
  function open(note = '') {
    if (!user()) {
      signIn();
      return;
    }
    dialog.showModal();
    status(note);
    void run(load);
  }
  el('orders-button').onclick = () => open();
  el('orders-refresh').onclick = () =>
    void run(async () => {
      status('');
      await load();
    });

  return {
    configure(paymentsEnabled: boolean) {
      enabled = paymentsEnabled;
      el('orders-button').hidden = !enabled;
    },
    get enabled() {
      return enabled;
    },
    open,
    clear() {
      generation++;
      requests.clear();
      dialog.close();
      for (const id of ['orders-purchases', 'orders-sales', 'orders-payouts', 'orders-tax', 'orders-sending'])
        el(id).replaceChildren();
      (el('tax-form') as HTMLFormElement).hidden = true;
      (el('sending-form') as HTMLFormElement).hidden = true;
      status('');
    },
    quote: (listing: string) =>
      api<{ quote: Quote }>('/api/orders/quote', {
        method: 'POST',
        body: JSON.stringify({ listing_id: listing }),
      }).then(data => data.quote),
    /** The postage services the buyer can choose for a listing, or null when postage is the fixed charge. */
    postage: (listing: string) =>
      api<{ options: PostageOption[] | null }>('/api/orders/postage', {
        method: 'POST',
        body: JSON.stringify({ listing_id: listing }),
      }).then(data => data.options),
    /** Reserves the item and sends the buyer to the payment page. `postage` is the service they chose, if any. */
    async buy(listing: string, postage?: PostageOption) {
      const request = requests.get(listing) || crypto.randomUUID();
      requests.set(listing, request);
      const data = await api<{ order: Order; checkout_url?: string }>('/api/orders', {
        method: 'POST',
        // The buyer has ticked the box asking for buyer protection to start when they pay.
        body: JSON.stringify({
          listing_id: listing,
          request_id: request,
          protection_start: true,
          ...(postage ? { postage_option: postage.code, postage_pence: postage.pence } : {}),
        }),
      }).catch(error => {
        // After a refusal from the server the next try is a new request (see shared/retry.ts).
        if (!sameRequestNextTry(error)) requests.delete(listing);
        throw error;
      });
      requests.delete(listing);
      if (data.checkout_url) location.assign(data.checkout_url);
      else open();
    },
    /** Handles the return from the payment or payout-setup pages. Returns true if it opened the dialog. */
    handleReturn(params: URLSearchParams) {
      if (!enabled || !user()) return false;
      if (params.has('order')) {
        open(
          params.has('cancelled')
            ? 'Payment was not completed. Your item is still reserved for a short time: pay or cancel below.'
            : 'Thank you. Your payment is being confirmed; press Refresh if the order still shows as not yet paid.',
        );
        return true;
      }
      if (params.has('payouts')) {
        open(
          params.get('payouts') === 'done'
            ? 'Payout details received. Verification can take a few minutes.'
            : 'Payout setup was not finished. Continue below.',
        );
        return true;
      }
      return false;
    },
  };
}
