import { AllEnterpriseModule, LicenseManager, ModuleRegistry } from "ag-charts-enterprise";

import { isAdvancedChartsBootstrapped, markAdvancedChartsBootstrapped } from "./chart-state";

export type AdvancedChartsBootstrapOptions = {
  licenseKey?: string;
  allowMissingLicense?: boolean;
};

let bootstrappedKey: string | undefined;
let bootstrappedAllowMissing: boolean | undefined;

export function bootstrapAdvancedCharts(options: AdvancedChartsBootstrapOptions = {}): void {
  const envKey =
    typeof process !== "undefined" ? process.env.NEXT_PUBLIC_AG_CHARTS_LICENSE_KEY : undefined;
  const licenseKey = (options.licenseKey ?? envKey ?? "").trim();
  const isProduction = typeof process !== "undefined" && process.env.NODE_ENV === "production";

  if (isAdvancedChartsBootstrapped()) {
    const changed =
      bootstrappedKey !== licenseKey ||
      bootstrappedAllowMissing !== Boolean(options.allowMissingLicense);
    if (changed) {
      throw new Error("AG Charts Enterprise has already been bootstrapped with different options");
    }
    return;
  }

  if (!licenseKey) {
    if ((isProduction && !options.allowMissingLicense) || options.allowMissingLicense === false) {
      throw new Error(
        "AG Charts Enterprise license key is required for enterprise chart families in production. " +
          "Set NEXT_PUBLIC_AG_CHARTS_LICENSE_KEY or use MIT community charts (breakdown, donut, stacked timeline, combined bar/line, scatter).",
      );
    }
    // eslint-disable-next-line no-console
    console.warn(
      "[arrusted/canvas] NEXT_PUBLIC_AG_CHARTS_LICENSE_KEY is not set; running AG Charts Enterprise in local trial mode.",
    );
  }

  if (licenseKey) {
    LicenseManager.setLicenseKey(licenseKey);
  }
  ModuleRegistry.registerModules([AllEnterpriseModule]);
  bootstrappedKey = licenseKey;
  bootstrappedAllowMissing = Boolean(options.allowMissingLicense);
  markAdvancedChartsBootstrapped();
}
