// app/dast/page.tsx
import { redirect } from "next/navigation";

export default function DASTRedirectPage() {
  redirect("/scans?tab=dast");
}
