/**
 * bimblyai intel monitor — Competitive Intelligence Cron Job
 *
 * Required environment variables:
 *   SUPABASE_URL            — Supabase project URL (already on Render)
 *   SUPABASE_SERVICE_ROLE_KEY — Supabase service role key (NOT anon key) for server-side writes
 *   SENDGRID_API_KEY        — SendGrid API key (already on Render)
 *   ANTHROPIC_API_KEY       — Anthropic API key (already on Render)
 *
 * Run standalone: node competitor-monitor/index.js
 * Or require as module: const monitor = require('./competitor-monitor'); await monitor.run();
 *
 * NOTE: Run the SQL in competitor-monitor/supabase-migration.sql in your Supabase
 * SQL editor before first use.
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const path = require('path');
const fs = require('fs');

const { createClient } = require('@supabase/supabase-js');
const sgMail = require('@sendgrid/mail');
const axios = require('axios');
const RssParser = require('rss-parser');

const competitors = require('./competitors');
const { checkPages } = require('./pageCheck');
const bimblyContext = require('./bimbly-context');

// ─── Supabase (service role for server-side writes) ───────────────────────────
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY
);

sgMail.setApiKey(process.env.SENDGRID_API_KEY);

const FROM_EMAIL = 'hello@bimblyai.com';
const TO_EMAIL = 'vaghefi@gmail.com';

const rssParser = new RssParser({ timeout: 10000 });

// ─── Helpers ──────────────────────────────────────────────────────────────────

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function formatDate(d) {
  return new Date(d).toLocaleDateString('en-CA', {
    year: 'numeric', month: 'long', day: 'numeric',
    timeZone: 'America/Toronto',
  });
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// ─── Supabase helpers ─────────────────────────────────────────────────────────

// Stored versions of one page, newest first (one row per distinct version; see pages.js).
// The old getSnapshot used maybeSingle(), which errored once a page had 2+ rows, so from
// March to Nov 2026 every page looked new each day and no page change was ever reported.
async function pageVersions(competitorName, key) {
  const { data, error } = await supabase
    .from('competitor_snapshots')
    .select('id, content_hash, content_text, updated_at')
    .eq('competitor_name', competitorName)
    .eq('snapshot_type', key)
    .is('guid', null)
    .order('updated_at', { ascending: false })
    .limit(50);
  if (error) throw error;
  return data || [];
}

async function touchVersion(id) {
  const { error } = await supabase.from('competitor_snapshots').update({ updated_at: new Date().toISOString() }).eq('id', id);
  if (error) throw error;
}

async function storeVersion(competitorName, key, hash, text) {
  const now = new Date().toISOString();
  const { error } = await supabase.from('competitor_snapshots').insert({
    competitor_name: competitorName, snapshot_type: key, content_hash: hash, content_text: text,
    guid: null, created_at: now, updated_at: now,
  });
  if (error) throw error;
}

async function newsGuidSeen(competitorName, guid) {
  const { data } = await supabase
    .from('competitor_snapshots')
    .select('id')
    .eq('competitor_name', competitorName)
    .eq('snapshot_type', 'news_guid')
    .eq('guid', guid)
    .maybeSingle();
  return !!data;
}

async function markNewsGuid(competitorName, guid) {
  await supabase.from('competitor_snapshots').upsert({
    competitor_name: competitorName,
    snapshot_type: 'news_guid',
    guid,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'competitor_name,snapshot_type,guid', ignoreDuplicates: true });
}

// ─── Fetchers ─────────────────────────────────────────────────────────────────

async function fetchNewsItems(competitor) {
  const query = encodeURIComponent(competitor.newsQuery);
  const feedUrl = `https://news.google.com/rss/search?q=${query}&hl=en-CA&gl=CA&ceid=CA:en`;
  const feed = await rssParser.parseURL(feedUrl);
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  return (feed.items || []).filter(item => {
    const pub = item.pubDate ? new Date(item.pubDate).getTime() : 0;
    return pub >= cutoff;
  }).map(item => ({
    title: item.title || '(no title)',
    link: item.link || item.guid,
    pubDate: item.pubDate,
    source: (item['source'] && item['source']['$'] && item['source']['$']['url'])
      ? item['source']['$']['url']
      : (item['source'] ? String(item['source']) : 'Google News'),
    guid: item.guid || item.link,
  }));
}

// ─── Per-competitor check ─────────────────────────────────────────────────────

async function checkCompetitor(competitor, isFirstRun) {
  const result = {
    name: competitor.name,
    news: [],       // new articles
    pageChanges: [], // [{ label, url, kind, added: [lines], removed: [lines] }]
    errors: [],
  };

  // 1. News
  try {
    const items = await fetchNewsItems(competitor);
    for (const item of items) {
      const seen = await newsGuidSeen(competitor.name, item.guid);
      if (!seen) {
        if (!isFirstRun) result.news.push(item);
        await markNewsGuid(competitor.name, item.guid);
      }
    }
  } catch (err) {
    result.errors.push(`News fetch failed: ${err.message}`);
  }

  // 2. Pages: home, pricing and any extra pages (see pages.js)
  const pages = await checkPages(competitor, {
    store: { versions: pageVersions, touch: touchVersion, insert: storeVersion },
    isFirstRun,
    pause: () => sleep(500), // gentle rate limiting between requests
  });
  result.pageChanges = pages.pageChanges;
  result.errors.push(...pages.errors);

  return result;
}

// ─── AI Analysis ─────────────────────────────────────────────────────────────

async function getAiAnalysis(allResults) {
  const changesSummary = allResults.map(r => {
    const parts = [];
    if (r.news.length) parts.push(`News (${r.news.length} articles): ${r.news.map(n => n.title).join('; ')}`);
    for (const c of r.pageChanges) {
      const clip = list => list.slice(0, 6).map(l => `"${l.slice(0, 160)}"`).join('; ');
      parts.push(`${c.label} changed (${c.url}).${c.added.length ? ` New text: ${clip(c.added)}.` : ''}${c.removed.length ? ` Removed text: ${clip(c.removed)}.` : ''}`);
    }
    if (!parts.length) parts.push('No changes detected.');
    return `${r.name}: ${parts.join(' | ')}`;
  }).join('\n');

  const userPrompt = `Here is what bimblyai's competitors did in the last 24 hours:

${changesSummary}

Here is bimblyai's current state:
- Name: ${bimblyContext.name}
- Tagline: ${bimblyContext.tagline}
- Pricing: ${bimblyContext.pricing.map(p => `${p.plan} CA$${p.price}/mo (${p.teamMembers})`).join(', ')}
- Multi-staff support: ${bimblyContext.multiStaff}
- Every plan includes: ${bimblyContext.everyPlanIncludes.join('; ')}
- Shipped and live today: ${bimblyContext.keyFeatures.join('; ')}
- Not built yet: ${bimblyContext.missingFeatures.join('; ') || 'nothing listed'}
- Target customer: ${bimblyContext.targetCustomer}
- Geographic focus: ${bimblyContext.geographicFocus}
- Languages: ${bimblyContext.languages}

This list is generated from bimblyai's codebase, so it is accurate. Everything under "Shipped and live today" exists now: never call it missing, a gap, a blindspot or a priority to build. Only treat something as missing if it is under "Not built yet" or is clearly absent from both lists.

Respond with ONLY a valid JSON object (no markdown, no commentary) with these fields:
{
  "edges": ["string", ...],
  "blindspots": ["string", ...],
  "pricingSignal": "string",
  "urgentFlag": "string or null",
  "summary": "string"
}`;

  const response = await axios.post(
    'https://api.anthropic.com/v1/messages',
    {
      model: 'claude-sonnet-4-6',
      max_tokens: 1000,
      system: 'You are a sharp, opinionated product strategist advising an early-stage AI SaaS startup called bimblyai. You will be given a summary of what Bimbly\'s competitors have done in the last 24 hours and Bimbly\'s current state. Write a concise strategic analysis. Be direct. No fluff. No em dashes. Use plain language a founder can act on.',
      messages: [{ role: 'user', content: userPrompt }],
    },
    {
      headers: {
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      timeout: 30000,
    }
  );

  const raw = response.data.content[0].text.trim();
  // Strip markdown code fences if present
  const cleaned = raw.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '').trim();
  return JSON.parse(cleaned);
}

// ─── HTML Email Builder ───────────────────────────────────────────────────────

function buildHtml(allResults, analysis, isFirstRun, date, briefOnly = false) {
  const today = formatDate(date);

  const urgentBanner = analysis && analysis.urgentFlag
    ? `<div style="background:#dc2626;color:#fff;padding:14px 24px;font-size:14px;font-weight:600;border-radius:6px;margin-bottom:16px;">
        ⚠ URGENT: ${analysis.urgentFlag}
      </div>`
    : '';

  // Analysis section (dark navy)
  const analysisSection = analysis
    ? `<div style="background:#0f172a;border-radius:8px;padding:24px;margin-top:24px;color:#e2e8f0;">
        <div style="font-size:16px;font-weight:700;color:#ffffff;margin-bottom:16px;">bimblyai strategic analysis</div>
        ${analysis.urgentFlag ? `<div style="background:#7f1d1d;border-left:4px solid #dc2626;padding:10px 14px;border-radius:4px;margin-bottom:14px;color:#fca5a5;font-size:13px;"><strong>Urgent:</strong> ${analysis.urgentFlag}</div>` : ''}
        ${analysis.edges && analysis.edges.length ? `
          <div style="margin-bottom:12px;">
            <div style="font-size:12px;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;">Edges</div>
            ${analysis.edges.map(e => `<div style="margin-bottom:4px;font-size:13px;">✅ ${e}</div>`).join('')}
          </div>` : ''}
        ${analysis.blindspots && analysis.blindspots.length ? `
          <div style="margin-bottom:12px;">
            <div style="font-size:12px;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;">Blindspots</div>
            ${analysis.blindspots.map(b => `<div style="margin-bottom:4px;font-size:13px;">⚠️ ${b}</div>`).join('')}
          </div>` : ''}
        ${analysis.pricingSignal ? `
          <div style="margin-bottom:12px;">
            <div style="font-size:12px;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;">Pricing Signal</div>
            <div style="font-size:13px;color:#cbd5e1;">${analysis.pricingSignal}</div>
          </div>` : ''}
        ${analysis.summary ? `
          <div style="border-top:1px solid #1e293b;padding-top:14px;margin-top:14px;">
            <div style="font-size:12px;color:#94a3b8;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;">Summary</div>
            <div style="font-size:13px;color:#cbd5e1;line-height:1.6;">${analysis.summary}</div>
          </div>` : ''}
      </div>`
    : `<div style="background:#1e293b;border-radius:8px;padding:20px;margin-top:24px;color:#94a3b8;font-size:13px;">Strategic analysis unavailable for this run.</div>`;

  if (briefOnly) {
    return `<!DOCTYPE html><html><body style="font-family:system-ui,sans-serif;max-width:900px;margin:0 auto;padding:16px;background:#f8fafc;">
      <div style="background:#1e293b;padding:20px 24px;border-radius:8px 8px 0 0;display:flex;justify-content:space-between;align-items:center;width:100%;box-sizing:border-box;">
        <img src="https://bimblyai.com/assets/bimblyai-logo-primary.svg" alt="bimblyai" style="height:64px;display:block;">
        <span style="font-size:13px;color:#9ca3af;">${today}</span>
      </div>
      <div style="background:#fff;padding:24px;border-radius:0 0 8px 8px;box-shadow:0 1px 3px rgba(0,0,0,0.08);">
        ${urgentBanner}
        <p style="color:#111827;font-size:14px;margin:0 0 16px;">The full report is attached as a PDF. The strategic analysis is shown below.</p>
        ${analysisSection}
        <div style="text-align:center;margin-top:28px;font-size:11px;color:#94a3b8;border-top:1px solid #e2e8f0;padding-top:16px;">
          Generated by bimblyai intel monitor &middot; Next run tomorrow at 7:00 AM ET
        </div>
      </div>
    </body></html>`;
  }

  // Full inline email — competitor cards
  const competitorCards = allResults
    .filter(r => r.news.length || r.pageChanges.length)
    .map(r => {
      const badges = [];
      const items = [];
      // News titles and page text come from other sites: always escape
      const escHtml = t => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const safeUrl = u => (/^https?:\/\//i.test(String(u || '')) ? escHtml(u) : '#');

      r.news.forEach(n => {
        const pub = n.pubDate ? new Date(n.pubDate).toLocaleTimeString('en-CA', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Toronto' }) : '';
        badges.push('<span style="background:#f0fdf4;color:#16a34a;border:1px solid #bbf7d0;border-radius:999px;font-size:11px;font-weight:600;padding:2px 10px;display:inline-block;letter-spacing:0.03em;">News</span>');
        items.push(`<div style="margin-bottom:10px;padding-bottom:10px;border-bottom:1px solid #f1f5f9;">
          <a href="${safeUrl(n.link)}" style="color:#111827;text-decoration:none;font-size:14px;font-weight:600;">${escHtml(n.title)}</a>
          <div style="font-size:12px;color:#6b7280;margin-top:4px;">${escHtml(n.source)} &middot; ${pub}</div>
        </div>`);
      });

      for (const c of r.pageChanges) {
        badges.push(c.kind === 'pricing'
          ? '<span style="background:#eff6ff;color:#2563eb;border:1px solid #bfdbfe;border-radius:999px;font-size:11px;font-weight:600;padding:2px 10px;display:inline-block;letter-spacing:0.03em;">Pricing Change</span>'
          : '<span style="background:#fdf4ff;color:#9333ea;border:1px solid #e9d5ff;border-radius:999px;font-size:11px;font-weight:600;padding:2px 10px;display:inline-block;letter-spacing:0.03em;">Site Change</span>');
        const lines = (list, sign, color) => list.slice(0, 6).map(l => `<div style="color:${color};">${sign} ${escHtml(l.slice(0, 200))}</div>`).join('');
        items.push(`<div style="margin-bottom:10px;padding-bottom:10px;border-bottom:1px solid #f1f5f9;">
          <div style="font-size:13px;font-weight:600;color:#111827;">${escHtml(c.label)} changed &middot; <a href="${safeUrl(c.url)}" style="color:#2563eb;font-weight:400;">open page</a></div>
          <div style="font-size:12px;margin-top:6px;font-family:monospace;background:#f9fafb;padding:8px;border-radius:4px;line-height:1.5;">${lines(c.added, '+', '#15803d')}${lines(c.removed, '−', '#b91c1c')}</div>
        </div>`);
      }

      const uniqueBadges = [...new Set(badges)];
      return `<div style="border:1px solid #e2e8f0;border-radius:8px;padding:16px 20px;margin-bottom:16px;background:#fff;">
        <div style="display:flex;align-items:center;justify-content:space-between;border-bottom:2px solid #e5e7eb;padding-bottom:10px;margin-bottom:12px;flex-wrap:wrap;gap:6px;">
          <div style="font-size:16px;font-weight:700;color:#111827;">${r.name}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">${uniqueBadges.join('')}</div>
        </div>
        ${items.join('')}
      </div>`;
    }).join('');

  const noChanges = !competitorCards
    ? '<p style="color:#111827;font-size:14px;">No competitor changes detected today.</p>'
    : '';

  return `<!DOCTYPE html><html><body style="font-family:system-ui,sans-serif;max-width:900px;margin:0 auto;padding:16px;background:#f8fafc;">
    <div style="background:#1e293b;padding:20px 24px;border-radius:8px 8px 0 0;display:flex;justify-content:space-between;align-items:center;width:100%;box-sizing:border-box;">
      <img src="https://bimblyai.com/assets/bimblyai-logo-primary.svg" alt="bimblyai" style="height:64px;display:block;">
      <span style="font-size:13px;color:#9ca3af;">${today}${isFirstRun ? ' (Baseline)' : ''}</span>
    </div>
    <div style="background:#fff;padding:24px;border-radius:0 0 8px 8px;box-shadow:0 1px 3px rgba(0,0,0,0.08);">
      ${urgentBanner}
      ${competitorCards}
      ${noChanges}
      ${analysisSection}
      <div style="text-align:center;margin-top:28px;font-size:11px;color:#94a3b8;border-top:1px solid #e2e8f0;padding-top:16px;">
        Generated by bimblyai intel monitor &middot; Next run tomorrow at 7:00 AM ET
      </div>
    </div>
  </body></html>`;
}

// ─── PDF via Puppeteer ────────────────────────────────────────────────────────

async function generatePdf(html, outputPath) {
  // Lazy-require puppeteer so missing package doesn't crash non-PDF runs
  const puppeteer = require('puppeteer');
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: 'networkidle0' });
  await page.pdf({ path: outputPath, format: 'A4', margin: { top: '20px', bottom: '20px', left: '20px', right: '20px' } });
  await browser.close();
}

// ─── Send Email ───────────────────────────────────────────────────────────────

async function sendEmail(subject, html, pdfPath) {
  const msg = {
    to: TO_EMAIL,
    from: FROM_EMAIL,
    subject,
    html,
  };

  if (pdfPath && fs.existsSync(pdfPath)) {
    const pdfContent = fs.readFileSync(pdfPath);
    msg.attachments = [{
      content: pdfContent.toString('base64'),
      filename: path.basename(pdfPath),
      type: 'application/pdf',
      disposition: 'attachment',
    }];
  }

  await sgMail.send(msg);
  console.log(`[email] Sent: ${subject}`);
}

// ─── Main run ─────────────────────────────────────────────────────────────────

async function run() {
  console.log('\n========================================');
  console.log('bimblyai intel monitor starting...');
  console.log(`Run date: ${todayStr()}`);
  console.log('========================================\n');

  console.log('IMPORTANT: Run the SQL in competitor-monitor/supabase-migration.sql');
  console.log('in your Supabase SQL editor before first use.\n');

  // Determine if this is the first run (no snapshots in DB at all)
  const { count } = await supabase
    .from('competitor_snapshots')
    .select('id', { count: 'exact', head: true });
  const isFirstRun = count === 0;

  if (isFirstRun) {
    console.log('[first-run] No existing snapshots found. Storing baselines...');
  }

  // Check all competitors
  const allResults = [];
  for (const competitor of competitors) {
    console.log(`[check] ${competitor.name}...`);
    try {
      const result = await checkCompetitor(competitor, isFirstRun);
      allResults.push(result);
      if (result.errors.length) {
        result.errors.forEach(e => console.warn(`  [warn] ${competitor.name}: ${e}`));
      }
      console.log(`  news=${result.news.length} page changes=${result.pageChanges.map(c => c.label).join(', ') || 'none'}`);
    } catch (err) {
      console.error(`  [error] ${competitor.name} failed entirely: ${err.message}`);
      allResults.push({ name: competitor.name, news: [], pageChanges: [], errors: [err.message] });
    }
    await sleep(1000); // polite delay between competitors
  }

  // Count total changes
  const totalChanges = allResults.reduce((sum, r) => sum + r.news.length + r.pageChanges.length, 0);

  console.log(`\n[summary] Total changes detected: ${totalChanges}`);

  const shouldSend = isFirstRun || totalChanges > 0 || process.env.DRY_RUN === 'true';

  let analysis = null;
  let emailSent = false;
  let pdfPath = null;
  let reportHtml = null;

  if (shouldSend) {
    // AI analysis
    try {
      console.log('[ai] Requesting strategic analysis from Claude...');
      analysis = await getAiAnalysis(allResults);
      console.log('[ai] Analysis received.');
    } catch (err) {
      console.error(`[ai] Analysis failed: ${err.message}`);
      analysis = null;
    }

    const date = new Date();
    const dateStr = todayStr();
    const totalItems = totalChanges;

    let subject, html;

    if (isFirstRun) {
      subject = `bimblyai intel -- baseline report -- ${dateStr}`;
      html = buildHtml(allResults, analysis, true, date, false);
    } else {
      subject = `bimblyai intel report -- ${dateStr} -- ${totalItems} update${totalItems !== 1 ? 's' : ''} detected`;

      if (totalItems > 6) {
        // Generate full HTML for PDF
        const fullHtml = buildHtml(allResults, analysis, false, date, false);

        pdfPath = path.join(__dirname, `bimblyai-intel-${dateStr}.pdf`);
        try {
          console.log('[pdf] Generating PDF...');
          await generatePdf(fullHtml, pdfPath);
          console.log(`[pdf] Written to ${pdfPath}`);
        } catch (err) {
          console.error(`[pdf] Generation failed: ${err.message}`);
          pdfPath = null;
        }

        // Brief HTML for email body
        html = buildHtml(allResults, analysis, false, date, true);
      } else {
        html = buildHtml(allResults, analysis, false, date, false);
      }
    }

    // Save HTML for local inspection
    const htmlOutputPath = path.join(__dirname, 'last-report.html');
    fs.writeFileSync(htmlOutputPath, html);
    reportHtml = html;
    console.log(`[html] Report saved to ${htmlOutputPath}`);

    if (process.env.DRY_RUN === 'true') {
      console.log('[email] DRY_RUN=true — skipping send.');
    } else {
      try {
        await sendEmail(subject, html, pdfPath);
        emailSent = true;
      } catch (err) {
        console.error(`[email] SendGrid failed: ${JSON.stringify(err.response?.body || err.message)}`);
      }
    }
  } else {
    console.log('[skip] No changes detected. No email will be sent.');
  }

  // Log run to DB
  const reportSummary = allResults.map(r => {
    const parts = [];
    if (r.news.length) parts.push(`${r.news.length} news`);
    if (r.pageChanges.length) parts.push(r.pageChanges.map(c => `${c.label} changed`).join(', '));
    if (r.errors.length) parts.push(`${r.errors.length} error(s)`);
    return `${r.name}: ${parts.join(', ') || 'no changes'}`;
  }).join(' | ');

  // Migration required — run once in Supabase SQL editor:
  // ALTER TABLE competitor_report_log ADD COLUMN IF NOT EXISTS report_html text;
  // ALTER TABLE competitor_report_log ADD COLUMN IF NOT EXISTS urgent_flag text;
  const { error: logError } = await supabase.from('competitor_report_log').insert({
    run_date: todayStr(),
    changes_detected: totalChanges,
    email_sent: emailSent,
    report_summary: reportSummary.slice(0, 2000),
    report_html: reportHtml || null,
    urgent_flag: (analysis && analysis.urgentFlag) ? analysis.urgentFlag : null,
  });

  if (logError) console.error('[db] Failed to log run:', logError.message);

  // Cleanup temp PDF
  if (pdfPath && fs.existsSync(pdfPath)) {
    fs.unlinkSync(pdfPath);
  }

  console.log('\n[done] Run complete.');
  console.log(`  Changes detected: ${totalChanges}`);
  console.log(`  Email sent: ${emailSent}`);
}

// ─── Entry point ──────────────────────────────────────────────────────────────

module.exports = { run, checkCompetitor, buildHtml };

if (require.main === module) {
  run().catch(err => {
    console.error('[fatal]', err);
    process.exit(1);
  });
}
