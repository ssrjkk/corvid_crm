import { Suspense } from "react"
import { DetailSkeleton } from "@/components/detail-skeleton"
import DealDetail from "./deal-detail"

export default function DealDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  return (
    <Suspense fallback={<DetailSkeleton caption="Загружается сделка" />}>
      <DealDetailLoader params={params} />
    </Suspense>
  )
}

async function DealDetailLoader({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <DealDetail dealId={id} />
}
