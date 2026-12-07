// app/sast/page.tsx
import { redirect } from "next/navigation";

export default function SASTRedirectPage() {
  redirect("/scans?tab=sast");
}
