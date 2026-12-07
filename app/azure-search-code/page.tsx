// app/azure-search-code/page.tsx
import { redirect } from "next/navigation";

export default function AzureSearchCodeRedirectPage() {
  redirect("/scans?tab=azure-search-code");
}
