'use strict';

/**
 * Market research in the admin console (Market research tab).
 *
 * Reports live in competitor_report_log:
 *   report_type 'daily'    — competitor-monitor/index.js, every day (report_html saved
 *                            only on days with changes)
 *   report_type 'research' — competitor-monitor/researchReport.js, on demand
 *   report_type 'pricing'  — competitor-monitor/pricingReport.js, on demand: Bimbly's
 *                            plans vs every competitor's tiers + pricing-model advice
 * Same rows as the older /intel portal (server/intelRoutes.js), which still works.
 *
 *   GET  /admin/api/reports?type=all|daily|research|pricing  list (no HTML)
 *   GET  /admin/reports/:id                          one report's HTML, for the console's iframe
 *   POST /admin/api/research-report                  start a deep research report (~25 min)
 *   POST /admin/api/pricing-report                   start a pricing comparison (~10 min)
 */

const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY);

const TYPES = ['daily', 'research', 'pricing'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_LIMIT = 500;

// Report HTML holds text from competitor sites and the AI. Serve it with no scripts,
// no forms and no network except images, and sandboxed off this origin, so nothing in
// it can reach the admin session.
const REPORT_CSP = "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; font-src https: data:";

// One of each on-demand report at a time per server (each takes minutes of API calls).
// lastError is shown in the console when the last run failed.
const jobs = {
  research: { running: null, lastError: null, label: 'research report', run: () => require('../competitor-monitor/researchReport').generateResearchReport() },
  pricing: { running: null, lastError: null, label: 'pricing comparison', run: () => require('../competitor-monitor/pricingReport').generatePricingReport() },
};
const jobState = j => ({ startedAt: j.running, lastError: j.lastError });

function startJob(kind, req, res) {
  const job = jobs[kind];
  if (job.running) return res.status(409).json({ error: `A ${job.label} is already being made.`, startedAt: job.running });
  job.running = new Date().toISOString();
  job.lastError = null;
  console.log(`Admin ${req.admin.email}: ${job.label} started`);
  Promise.resolve()
    .then(() => job.run())
    .then(() => console.log(`[admin] ${job.label} complete`))
    .catch(err => {
      console.error(`[admin] ${job.label} failed:`, err.message);
      job.lastError = { at: new Date().toISOString(), message: String(err.message).slice(0, 300) };
    })
    .finally(() => { job.running = null; });
  return res.status(202).json({ status: 'started', startedAt: job.running });
}

function mountReportRoutes(router, requireAdmin) {
  router.get('/admin/api/reports', requireAdmin, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const type = TYPES.includes(req.query.type) ? req.query.type : null;
    try {
      let q = supabase.from('competitor_report_log')
        .select('id, run_date, created_at, report_type, changes_detected, urgent_flag, email_sent, report_summary')
        .not('report_html', 'is', null)
        .order('run_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(LIST_LIMIT);
      if (type) q = q.eq('report_type', type);
      const { data, error } = await q;
      if (error) throw error;

      // Daily runs with no changes save no report; say how many so the gaps make sense
      const quiet = await supabase.from('competitor_report_log')
        .select('id', { count: 'exact', head: true })
        .is('report_html', null);

      res.json({
        reports: (data || []).map(r => ({
          id: r.id,
          date: r.run_date,
          createdAt: r.created_at,
          type: r.report_type || 'daily',
          changes: r.changes_detected || 0,
          urgent: r.urgent_flag || null,
          emailed: !!r.email_sent,
          summary: r.report_summary || '',
        })),
        quietDays: quiet.error ? null : quiet.count,
        researchRunning: jobs.research.running ? { startedAt: jobs.research.running } : null,
        jobs: { research: jobState(jobs.research), pricing: jobState(jobs.pricing) },
      });
    } catch (err) {
      console.error('GET /admin/api/reports error:', err.message);
      res.status(500).json({ error: 'Couldn’t load the reports just now. Try again in a minute.' });
    }
  });

  router.get('/admin/reports/:id', requireAdmin, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!UUID.test(req.params.id)) return res.status(404).send('Report not found.');
    const { data, error } = await supabase.from('competitor_report_log')
      .select('report_html').eq('id', req.params.id).maybeSingle();
    if (error) {
      console.error('GET /admin/reports/:id error:', error.message);
      return res.status(500).send('Couldn’t load this report. Try again in a minute.');
    }
    if (!data || !data.report_html) return res.status(404).send('Report not found.');
    res.set('Content-Security-Policy', REPORT_CSP);
    res.set('X-Frame-Options', 'SAMEORIGIN');
    res.type('html').send(data.report_html);
  });

  router.post('/admin/api/research-report', requireAdmin, (req, res) => startJob('research', req, res));
  router.post('/admin/api/pricing-report', requireAdmin, (req, res) => startJob('pricing', req, res));
}

module.exports = { mountReportRoutes, REPORT_CSP };
