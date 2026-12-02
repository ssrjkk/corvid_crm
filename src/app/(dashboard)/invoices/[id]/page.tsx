import { Suspense } from "react"
import { DetailSkeleton } from "@/components/detail-skeleton"
import InvoiceDetail from "./invoice-detail"

export default function InvoiceDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  return (
    <Suspense fallback={<DetailSkeleton caption="Загружается счёт" />}>
      <InvoiceDetailLoader params={params} />
    </Suspense>
  )
}

async function InvoiceDetailLoader({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <InvoiceDetail invoiceId={id} />
}
