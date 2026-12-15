# Q-Simutron Safe Staging Verification Checklist

## 1. Required Staging Environment Variables
Set these in your local staging shell or `.env.staging` (never point to `eprgqndgxuycxqnbfznb`):
- `STAGING_SUPABASE_URL`
- `STAGING_SUPABASE_SERVICE_ROLE_KEY`
- `STAGING_DATABASE_URL`

## 2. Migration Ordering
Apply migrations in order on the **staging** database only:
1. `008` through `019` (existing foundation & billing migrations)
2. `020_prediction_accuracy_system.sql` (`prediction_snapshots`, `prediction_outcomes`, `prediction_outcome_revisions` + RLS policies)

## 3. Run Safe Staging Verification
```bash
cd backend
npm run verify:staging
```
The script refuses to execute if any `STAGING_*` variable is missing or matches the production Supabase project (`eprgqndgxuycxqnbfznb`).
