import { Suspense } from "react"
import { DetailSkeleton } from "@/components/detail-skeleton"
import ContactDetail from "./contact-detail"

export default function ContactDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  return (
    <Suspense fallback={<DetailSkeleton caption="Загружается контакт" />}>
      <ContactDetailLoader params={params} />
    </Suspense>
  )
}

async function ContactDetailLoader({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <ContactDetail contactId={id} />
}
