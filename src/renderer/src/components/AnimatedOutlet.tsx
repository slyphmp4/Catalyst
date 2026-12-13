import { useLocation, useOutlet } from "react-router-dom"

export function AnimatedOutlet() {
    const outlet = useOutlet()
    const { pathname } = useLocation()

    // Key by path only. Query updates must keep form state and scroll position.
    return (
        <div key={pathname} className="route-enter flex min-h-full flex-col overflow-hidden">
            {outlet}
        </div>
    )
}
