/**
 * The app's copies of the shared modules, in one module so that loading them is one chunk the app
 * shell does not carry; `runtime.ts` imports it when the first component loads.
 */
import * as react from "react"
import * as reactJsxRuntime from "react/jsx-runtime"
import * as reactDom from "react-dom"
import * as tanstackReactQuery from "@tanstack/react-query"
import * as uiAlertDialog from "@audit/ui/alert-dialog.tsx"
import * as uiAvatar from "@audit/ui/avatar.tsx"
import * as uiBadge from "@audit/ui/badge.tsx"
import * as uiBreadcrumb from "@audit/ui/breadcrumb.tsx"
import * as uiButton from "@audit/ui/button.tsx"
import * as uiCard from "@audit/ui/card.tsx"
import * as uiCheckbox from "@audit/ui/checkbox.tsx"
import * as uiCollapsible from "@audit/ui/collapsible.tsx"
import * as uiContextMenu from "@audit/ui/context-menu.tsx"
import * as uiDialog from "@audit/ui/dialog.tsx"
import * as uiDrawer from "@audit/ui/drawer.tsx"
import * as uiEmpty from "@audit/ui/empty.tsx"
import * as uiField from "@audit/ui/field.tsx"
import * as uiInput from "@audit/ui/input.tsx"
import * as uiItem from "@audit/ui/item.tsx"
import * as uiKbd from "@audit/ui/kbd.tsx"
import * as uiLabel from "@audit/ui/label.tsx"
import * as uiMenu from "@audit/ui/menu.tsx"
import * as uiPopover from "@audit/ui/popover.tsx"
import * as uiPreviewCard from "@audit/ui/preview-card.tsx"
import * as uiProgress from "@audit/ui/progress.tsx"
import * as uiScrollArea from "@audit/ui/scroll-area.tsx"
import * as uiSegmentedControl from "@audit/ui/segmented-control.tsx"
import * as uiSelect from "@audit/ui/select.tsx"
import * as uiSheet from "@audit/ui/sheet.tsx"
import * as uiSkeleton from "@audit/ui/skeleton.tsx"
import * as uiSpinner from "@audit/ui/spinner.tsx"
import * as uiSwitch from "@audit/ui/switch.tsx"
import * as uiTable from "@audit/ui/table.tsx"
import * as uiTabs from "@audit/ui/tabs.tsx"
import * as uiTextarea from "@audit/ui/textarea.tsx"
import * as uiToggleGroup from "@audit/ui/toggle-group.tsx"
import * as uiTooltip from "@audit/ui/tooltip.tsx"

export {
  react,
  reactJsxRuntime,
  reactDom,
  tanstackReactQuery,
  uiAlertDialog,
  uiAvatar,
  uiBadge,
  uiBreadcrumb,
  uiButton,
  uiCard,
  uiCheckbox,
  uiCollapsible,
  uiContextMenu,
  uiDialog,
  uiDrawer,
  uiEmpty,
  uiField,
  uiInput,
  uiItem,
  uiKbd,
  uiLabel,
  uiMenu,
  uiPopover,
  uiPreviewCard,
  uiProgress,
  uiScrollArea,
  uiSegmentedControl,
  uiSelect,
  uiSheet,
  uiSkeleton,
  uiSpinner,
  uiSwitch,
  uiTable,
  uiTabs,
  uiTextarea,
  uiToggleGroup,
  uiTooltip,
}
