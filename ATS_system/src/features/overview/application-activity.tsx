import { useTranslation } from 'react-i18next'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { formatDate, formatNumber } from '../../shared/i18n'
import type { AppLanguage } from '../../shared/i18n'
import { DataTable, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '../../shared/ui/data-display'
import { EmptyState } from '../../shared/ui/feedback'
import type { OverviewModel } from './overview-model'

export function ApplicationActivity({ activity, bucketDays, language }: Pick<OverviewModel, 'activity' | 'bucketDays'> & { language: AppLanguage }) {
  const { t } = useTranslation()
  const rtl = language === 'ar'
  const maximum = Math.max(2, ...activity.map(({ count }) => count + 1))
  return (
    <section className="overview-panel activity-panel" aria-labelledby="activity-title" aria-describedby="activity-description">
      <div className="overview-panel-heading">
        <h2 id="activity-title">{t('activityHeading')}</h2>
        <p id="activity-description">{t(bucketDays === 1 ? 'activityDaily' : 'activityWeekly')}</p>
      </div>
      {activity.length ? (
        <>
          <div className="activity-chart">
            <ResponsiveContainer width="100%" height="100%" minWidth={0} initialDimension={{ width: 480, height: 204 }}>
              <BarChart data={activity} accessibilityLayer aria-label={t('activityChart')}
                margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis dataKey="date" reversed={rtl} interval="preserveStartEnd" minTickGap={32} height={28}
                  tickFormatter={(date: string) => formatDate(date, language, 'axis')}
                  tick={{ fill: 'var(--ink-secondary)', fontSize: 11 }} tickLine={false} axisLine={false} />
                <YAxis orientation={rtl ? 'right' : 'left'} allowDecimals={false} width={26}
                  domain={[0, maximum]} tickCount={Math.min(5, maximum + 1)}
                  tickFormatter={(count: number) => formatNumber(count, language)}
                  tick={{ fill: 'var(--ink-secondary)', fontSize: 11 }} tickLine={false} axisLine={false} />
                <Tooltip isAnimationActive={false} cursor={{ fill: 'var(--surface-secondary)' }}
                  contentStyle={{ borderColor: 'var(--border)', borderRadius: 'var(--radius-sm)', color: 'var(--ink)', fontSize: 'var(--text-table)' }}
                  labelFormatter={(date) => formatDate(String(date), language)}
                  formatter={(count) => [formatNumber(Number(count), language), t('applicationCount')]} />
                <Bar dataKey="count" name={t('applicationCount')} fill="var(--info)" maxBarSize={24}
                  radius={[2, 2, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <details className="activity-details">
            <summary>{t('activityTable')}</summary>
            <DataTable caption={t('activityHeading')}>
              <TableHeader><TableRow><TableHeading>{t('activityDate')}</TableHeading><TableHeading>{t('applicationCount')}</TableHeading></TableRow></TableHeader>
              <TableBody>
                {activity.map(({ date, count }) => (
                  <TableRow key={date}>
                    <TableCell><time dateTime={date.slice(0, 10)}>{formatDate(date, language)}</time></TableCell>
                    <TableCell>{formatNumber(count, language)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </DataTable>
          </details>
        </>
      ) : <EmptyState title={t('periodEmpty')} description={t('periodEmptyBody')} />}
    </section>
  )
}
