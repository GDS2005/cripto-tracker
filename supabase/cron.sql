select cron.unschedule(jobid)
from cron.job
where jobname = 'process-crypto-alerts';

select cron.schedule(
  'process-crypto-alerts',
  '* * * * *',
  $job$
    select net.http_post(
      url := (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'project_url'
      ) || '/functions/v1/process-alerts',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'cron_secret'
        )
      ),
      body := '{}'::jsonb
    );
  $job$
);

select cron.unschedule(jobid)
from cron.job
where jobname = 'prune-alert-notifications';

select cron.schedule(
  'prune-alert-notifications',
  '17 3 * * *',
  $job$
    delete from public.alert_notifications
    where triggered_at < now() - interval '90 days'
      and email_status = 'sent'
      and discord_status = 'sent';
  $job$
);
