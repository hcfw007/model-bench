# Changes in this run's merge request (vs main)

```diff
--- a/.ci/unit.yml
+++ b/.ci/unit.yml
@@ -3,3 +3,3 @@ unit:
   needs: [install]
-  script: pnpm test --runInBand
+  script: TZ=Pacific/Auckland pnpm test --runInBand
--- a/src/cart/coupon.ts
+++ b/src/cart/coupon.ts
@@ -12,2 +12,3 @@
   const rate = couponRate(code);
+  const legacyRate = rate * 100;
   return applyRate(total, rate);
```
