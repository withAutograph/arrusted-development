import type { Preview } from "@storybook/react-vite";
import { bootstrapAdvancedCharts } from "../packages/design-systems/core/compositions/charting/charts-advanced";

import "./preview.css";
import "./storybook.css";

bootstrapAdvancedCharts({ allowMissingLicense: true });

const preview: Preview = {
  parameters: {
    layout: "fullscreen",
  },
};

export default preview;
