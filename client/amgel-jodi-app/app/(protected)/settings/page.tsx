import WhatsAppUpdatesSetting from '../../../components/settings/WhatsAppUpdatesSetting'

export default function Settings() {
  return (
    <div className="container mx-auto px-4 py-8 max-w-2xl">
      <h1 className="text-3xl font-bold text-myColor-900 mb-6">Settings</h1>
      <div className="space-y-4">
        <WhatsAppUpdatesSetting />
      </div>
    </div>
  )
}
