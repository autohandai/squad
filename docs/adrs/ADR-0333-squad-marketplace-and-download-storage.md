# ADR-0333. Store Squad marketplace listings and release counters in squad-db

Status: Accepted

The Squad API binds its marketplace tables in `squad-db` as `MARKETPLACE`. The website uses the same database for platform download counters. Squad account and memory metadata continue to use `squad-control-plane`. The analytics worker reads release totals from `squad-db` and stores its time series in the products database.

Copy marketplace data before changing the binding. Compare the old and new data at cutover. Each download row tracks the count imported from code-db so a final copy can add late requests without counting an earlier import twice.
