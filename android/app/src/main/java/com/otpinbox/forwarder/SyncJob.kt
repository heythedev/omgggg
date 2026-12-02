package com.otpinbox.forwarder

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context

/**
 * Background work: every ~15 minutes tells the server "this phone is alive" (so the team sees it
 * online), and retries any messages that couldn't be sent because the phone was offline.
 */
class SyncJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        Thread {
            var retry = false
            if (Prefs.isPaired(this)) {
                try {
                    Api.heartbeat(this)
                } catch (e: Api.HttpError) {
                    if (e.code == 401) Prefs.markDisconnected(this)
                } catch (e: Exception) {
                    retry = true
                }
                if (!Outbox.flush(this)) retry = Prefs.isPaired(this)
            }
            jobFinished(params, retry && params.jobId == RETRY_ID)
        }.start()
        return true
    }

    override fun onStopJob(params: JobParameters) = true

    companion object {
        private const val PERIODIC_ID = 1
        private const val RETRY_ID = 2

        private fun builder(c: Context, id: Int) =
            JobInfo.Builder(id, ComponentName(c, SyncJob::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)

        fun schedulePeriodic(c: Context) {
            val js = c.getSystemService(JobScheduler::class.java)
            if (js.getPendingJob(PERIODIC_ID) != null) return
            js.schedule(builder(c, PERIODIC_ID).setPeriodic(15 * 60 * 1000L).setPersisted(true).build())
        }

        /** Runs as soon as there is internet, then backs off until the queue is empty. */
        fun scheduleRetry(c: Context) {
            if (Outbox.size(c) == 0 || !Prefs.isPaired(c)) return
            c.getSystemService(JobScheduler::class.java).schedule(
                builder(c, RETRY_ID)
                    .setBackoffCriteria(30_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
                    .setPersisted(true)
                    .build()
            )
        }
    }
}
