import type { Metadata } from "next";
import { DeletedSettings } from "@/components/settings/deleted-settings";

export const metadata: Metadata = { title: "Deleted items" };

export default function DeletedSettingsPage() {
  return <DeletedSettings />;
}
