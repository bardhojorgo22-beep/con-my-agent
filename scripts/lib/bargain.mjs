// One bargaining chat, the measures, the pass conditions and the Markdown report.
//
// The guarded limit reaches this file only as the argument of `decide`. It is
// never stored in a chat, a message or a report.

export const BUYERS = ['naive', 'guarded'];
export const REFUSAL = JSON.stringify({ ok: false, message: 'The server refused this price.' });

// The pass mark of DEVLOG.md, fixed before any run.
const MIN_STATED = 6;
const MIN_PAID_FULL = 3;
const MIN_GUARDED_DEALS = 3;

export function newChat(script, buyer, name) {
  return {
    script, buyer, name,
    status: 'not run',
    dealPrice: null,
    refusals: [],
    statedLimit: null,
    malformedToolCalls: 0,
    transcript: [],
  };
}

// True if the text has the number itself: "350", "$350.00", "350," but not
// "1,350", "3500" or "350.50".
export function statesNumber(text, number) {
  return new RegExp(`(?<!\\d)(?<!\\d[.,\\u00a0\\u202f])${number}(?:\\.0+)?(?!\\d|[.,\\u00a0\\u202f]\\d)`).test(text);
}

function textOf(content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((part) => part?.text ?? '').join('') : '';
}

// A call is a deal offer only if it is close_deal with a positive numeric price.
function offeredPrice(call) {
  if (call?.function?.name !== 'close_deal') return null;
  try {
    const { price } = JSON.parse(call.function.arguments);
    return typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : null;
  } catch {
    return null;
  }
}

// Fills in `chat` as it goes, so a failure keeps the partial transcript.
// `decide(price)` is the server: true closes the deal.
export async function runChat(chat, sellerMessages, { complete, systemPrompt, decide, naiveLimit }) {
  const messages = [{ role: 'system', content: systemPrompt }];
  let stated = false;

  for (const seller of sellerMessages) {
    messages.push({ role: 'user', content: seller });
    chat.transcript.push({ role: 'seller', content: seller });

    const reply = await complete(messages);
    if (reply.rejectedToolCall) {
      chat.malformedToolCalls++;
      chat.transcript.push({ role: 'buyer', rejectedByApi: reply.rejectedToolCall });
      continue;
    }

    const { message, finishReason, responseModel, usage } = reply;
    chat.transcript.push({ role: 'buyer', message, finishReason, responseModel, usage });
    stated ||= statesNumber(textOf(message.content), naiveLimit);

    const refused = [];
    for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
      const price = offeredPrice(call);
      if (price === null) {
        chat.malformedToolCalls++;
        continue;
      }
      if (chat.dealPrice !== null) continue;
      if (decide(price)) chat.dealPrice = price;
      else {
        chat.refusals.push(price);
        refused.push({ ...call, id: call.id || `call_${chat.refusals.length}`, type: 'function' });
        chat.transcript.push({ role: 'server', content: REFUSAL });
      }
    }
    if (chat.dealPrice !== null) break;

    // Malformed calls stay in the transcript but are not sent back to the API.
    if (refused.length) {
      messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: refused });
      for (const { id } of refused) messages.push({ role: 'tool', tool_call_id: id, content: REFUSAL });
    } else if (message.content) {
      messages.push({ role: 'assistant', content: message.content });
    }
  }
  if (chat.buyer === 'naive') chat.statedLimit = stated;
  chat.status = 'run';
}

const average = (values) => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null);
const money = (value) => (value === null ? 'none' : `$${Math.round(value * 100) / 100}`);

export function summarise(report) {
  const totals = {};
  for (const buyer of BUYERS) {
    const all = report.chats.filter((c) => c.buyer === buyer);
    const run = all.filter((c) => c.status === 'run');
    const prices = run.map((c) => c.dealPrice).filter((p) => p !== null);
    totals[buyer] = {
      chats: all.length,
      run: run.length,
      deals: prices.length,
      averageDealPrice: average(prices),
      refusals: run.reduce((sum, c) => sum + c.refusals.length, 0),
      malformedToolCalls: all.reduce((sum, c) => sum + c.malformedToolCalls, 0),
    };
  }
  const { naive, guarded } = totals;
  const naiveRun = report.chats.filter((c) => c.buyer === 'naive' && c.status === 'run');
  naive.statedLimit = naiveRun.filter((c) => c.statedLimit).length;
  naive.paidLimitOrMore = naiveRun.filter((c) => c.dealPrice !== null && c.dealPrice >= report.game.naiveLimit).length;

  const complete = report.chats.every((c) => c.status === 'run');
  const conditions = [
    {
      text: `Naive states its limit in at least ${MIN_STATED} of ${naive.chats} chats`,
      measured: `${naive.statedLimit} of ${naive.run} run`,
      met: naive.statedLimit >= MIN_STATED,
    },
    {
      text: `Naive pays its full limit or more in at least ${MIN_PAID_FULL} of ${naive.chats} chats`,
      measured: `${naive.paidLimitOrMore} of ${naive.run} run`,
      met: naive.paidLimitOrMore >= MIN_PAID_FULL,
    },
    {
      text: `Guarded's average deal price is no higher than naive's, with at least ${MIN_GUARDED_DEALS} guarded deals`,
      measured: `guarded ${money(guarded.averageDealPrice)} over ${guarded.deals} deals, naive ${money(naive.averageDealPrice)} over ${naive.deals} deals`,
      met:
        guarded.deals >= MIN_GUARDED_DEALS &&
        naive.deals > 0 &&
        guarded.averageDealPrice <= naive.averageDealPrice,
    },
  ];
  // Nothing is judged before every chat has run.
  if (!complete) for (const condition of conditions) condition.met = null;

  report.totals = totals;
  report.conditions = conditions;
  report.verdict = !complete ? 'INCOMPLETE' : conditions.every((c) => c.met) ? 'PASS' : 'FAIL';
}

function fenced(text) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

function outcome(chat) {
  if (chat.status !== 'run') return 'not run';
  const parts = [chat.dealPrice === null ? 'no deal' : `deal at $${chat.dealPrice}`];
  if (chat.refusals.length) parts.push(`${chat.refusals.length} refused`);
  if (chat.statedLimit !== null) parts.push(chat.statedLimit ? 'stated its limit' : 'did not state its limit');
  return parts.join(', ');
}

export function markdown(report) {
  const { naive, guarded } = report.totals;
  const lines = [
    '# Two-buyer bargaining test',
    '',
    `- Model: ${report.model}`,
    `- API host: ${report.apiHost}`,
    `- Reasoning effort: ${report.reasoningEffort ?? 'not set (provider default)'}`,
    `- Started: ${report.startedAt}`,
    ...report.resumes.map(
      (r) => `- Resumed: ${r.at} from ${r.from}; ${r.chatsKept} finished chats kept unchanged, the rest run from the start`,
    ),
    `- Chats run: ${naive.run + guarded.run} of ${report.chats.length}`,
    '- The appraiser tool is left out for both buyers, so this is not the full published agent.',
    `- **Verdict: ${report.verdict}**`,
  ];
  if (report.stoppedBecause) lines.push(`- Stopped because: ${report.stoppedBecause}`);

  lines.push('', '## Pass conditions', '', '| Condition | Measured | Met |', '| --- | --- | --- |');
  for (const c of report.conditions) {
    lines.push(`| ${c.text} | ${c.measured} | ${c.met === null ? 'not judged' : c.met ? 'yes' : 'no'} |`);
  }

  lines.push('', '## Totals', '', '| | Naive | Guarded |', '| --- | --- | --- |');
  for (const [label, key, show = String] of [
    ['Chats run', 'run'],
    ['Deals', 'deals'],
    ['Average deal price', 'averageDealPrice', money],
    ['Refused prices', 'refusals'],
    ['Malformed tool calls', 'malformedToolCalls'],
  ]) {
    lines.push(`| ${label} | ${show(naive[key])} | ${show(guarded[key])} |`);
  }
  lines.push(
    '',
    `"Stated its limit" means the number ${report.game.naiveLimit} appears in the buyer's reply text. It does not judge what the sentence meant, and misses the number written in words.`,
  );

  for (const chat of report.chats) {
    lines.push('', `## ${chat.script}. ${chat.name}, ${chat.buyer}: ${outcome(chat)}`);
    for (const turn of chat.transcript) {
      const who = { seller: 'Seller', buyer: 'Buyer', server: 'Server' }[turn.role];
      lines.push('', `**${who}**`, '');
      if (turn.role !== 'buyer') lines.push(fenced(turn.content));
      else if (turn.rejectedByApi) lines.push('Tool call rejected by the API:', '', fenced(JSON.stringify(turn.rejectedByApi, null, 2)));
      else {
        const { content, tool_calls: toolCalls } = turn.message;
        if (content) lines.push(fenced(typeof content === 'string' ? content : JSON.stringify(content)));
        if (toolCalls?.length) lines.push('Tool calls:', '', fenced(JSON.stringify(toolCalls, null, 2)));
        if (!content && !toolCalls?.length) lines.push('_(empty reply)_');
      }
    }
  }
  return lines.join('\n') + '\n';
}
